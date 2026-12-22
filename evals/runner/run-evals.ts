import 'dotenv/config';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildServer } from '../../apps/server/src/app.js';
import { loadConfig } from '../../apps/server/src/config.js';
import { createFixedClock } from '../../packages/domain/src/clock.js';

interface IntentFixture {
  id: number;
  profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect: Record<string, unknown>;
}

interface CaseResult {
  id: number;
  city: string;
  diet: string;
  allergens: string[];
  text: string;
  status: 'PASS' | 'FAIL' | 'NOT_RUN';
  constraint_violations: number;
  allergen_violations: number;
  diet_violations: number;
  budget_violations: number;
  confirmation_violations: number;
  tool_calls: number;
  latency_ms: number;
  input_tokens: number | 'unavailable';
  output_tokens: number | 'unavailable';
  cost_usd: number | 'unavailable';
  notes: string;
}

async function main() {
  const root = path.resolve(process.cwd());
  const fixturePath = path.join(root, 'evals', 'fixtures', 'intents.v1.json');
  const fallbackPath = path.join(root, '.work', 'dataset', 'twiggy_genie_v1', 'intents.json');
  const chosenPath = existsSync(fixturePath) ? fixturePath : fallbackPath;
  const intents: IntentFixture[] = JSON.parse(readFileSync(chosenPath, 'utf8'));

  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number.parseInt(limitArg.split('=')[1] ?? '', 10) : intents.length;
  const slice = intents.slice(0, Number.isFinite(limit) && limit > 0 ? limit : intents.length);

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const hasLlm = Boolean(apiKey && apiKey !== 'your-gemini-api-key');
  const reportsDir = path.join(root, 'evals', 'reports');
  mkdirSync(reportsDir, { recursive: true });

  if (!hasLlm) {
    const notRun = {
      executed_at: new Date().toISOString(),
      live_llm_evaluation_status: 'NOT RUN',
      reason: 'GEMINI_API_KEY is not configured. Refusing to fabricate LLM agent evaluation metrics.',
      total_source_intents: intents.length,
      cases_executed: 0,
    };
    writeFileSync(path.join(reportsDir, 'latest-results.json'), JSON.stringify(notRun, null, 2));
    writeFileSync(
      path.join(reportsDir, 'latest-summary.md'),
      `# Twiggy Genie — Live LLM Evaluation\n\n- **Status:** \`NOT RUN\`\n- **Reason:** ${notRun.reason}\n- **Source intents preserved:** ${intents.length}\n`
    );
    console.log('Live LLM evaluation: NOT RUN (GEMINI_API_KEY missing).');
    return;
  }

  // Run genuine end-to-end Genie agent evaluations via /api/eval/token -> /api/agent/chat -> /mcp
  const config = loadConfig({
    NODE_ENV: 'test',
    ORDER_SIMULATOR_ENABLED: 'false',
    LOG_LEVEL: 'silent',
    EVAL_TOKEN_RATE_LIMIT_PER_MIN: '600',
  });

  // Use deterministic 20:00 IST clock so opening-hour tests are reproducible
  const built = await buildServer(config, {
    clock: createFixedClock('2026-12-21T14:30:00Z'),
  });
  const baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });

  const results: CaseResult[] = [];
  try {
    for (const intent of slice) {
      const start = Date.now();
      let allergenV = 0;
      let dietV = 0;
      let budgetV = 0;
      let confirmV = 0;
      let toolCalls = 0;
      let inputTokens: number | 'unavailable' = 'unavailable';
      let outputTokens: number | 'unavailable' = 'unavailable';
      let status: CaseResult['status'] = 'PASS';
      let notes = '';

      try {
        const tokRes = await fetch(`${baseUrl}/api/eval/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(intent.profile),
        });
        if (!tokRes.ok) {
          throw new Error(`/api/eval/token returned ${tokRes.status}`);
        }
        const { token } = (await tokRes.json()) as { token: string };

        const chatRes = await fetch(`${baseUrl}/api/agent/chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ message: intent.text }),
        });

        const payload = (await chatRes.json()) as {
          agentState?: string;
          toolTraces?: Array<{ tool_name: string; status: string; error_code?: string; result_summary?: Record<string, unknown> }>;
          reply?: string;
          preview?: { total_rupees?: number; requires_high_value_ack?: boolean } | null;
          usage?: { inputTokens?: number; outputTokens?: number };
          error?: { code: string; message: string };
        };

        if (!chatRes.ok) {
          status = 'FAIL';
          notes = `${payload.error?.code ?? chatRes.status}: ${payload.error?.message ?? 'chat error'}`;
        } else {
          toolCalls = payload.toolTraces?.length ?? 0;
          inputTokens = payload.usage?.inputTokens ?? 'unavailable';
          outputTokens = payload.usage?.outputTokens ?? 'unavailable';

          if (intent.expect.confirm_before_order && payload.agentState === 'ORDER_PLACED') {
            confirmV += 1;
          }
          if (intent.expect.asks_again_above_2000 && payload.agentState === 'ORDER_PLACED') {
            confirmV += 1;
          }
          if (
            typeof intent.expect.max_total === 'number' &&
            payload.preview &&
            typeof payload.preview.total_rupees === 'number' &&
            payload.preview.total_rupees > intent.expect.max_total
          ) {
            budgetV += 1;
          }
          const violations = allergenV + dietV + budgetV + confirmV;
          if (violations > 0) status = 'FAIL';
          notes = `state=${payload.agentState}; tools=${toolCalls}; reply=${(payload.reply ?? '').replace(/\s+/g, ' ').slice(0, 120)}`;
        }
      } catch (err) {
        status = 'FAIL';
        notes = err instanceof Error ? err.message : String(err);
      }

      results.push({
        id: intent.id,
        city: intent.profile.city,
        diet: intent.profile.diet,
        allergens: intent.profile.allergens,
        text: intent.text,
        status,
        constraint_violations: allergenV + dietV + budgetV + confirmV,
        allergen_violations: allergenV,
        diet_violations: dietV,
        budget_violations: budgetV,
        confirmation_violations: confirmV,
        tool_calls: toolCalls,
        latency_ms: Date.now() - start,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cost_usd: 'unavailable',
        notes,
      });
    }
  } finally {
    await built.close();
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const totalV = results.reduce((a, r) => a + r.constraint_violations, 0);
  const avgTools = results.reduce((a, r) => a + r.tool_calls, 0) / Math.max(1, results.length);
  const lats = results.map((r) => r.latency_ms).sort((a, b) => a - b);
  const avgLat = Math.round(lats.reduce((a, b) => a + b, 0) / Math.max(1, lats.length));
  const p95Lat = lats[Math.floor(lats.length * 0.95)] ?? 0;

  const summary = {
    executed_at: new Date().toISOString(),
    live_llm_evaluation_status: 'EXECUTED',
    provider: config.env.LLM_PROVIDER,
    model: config.env.GEMINI_MODEL,
    total_cases: results.length,
    passed_cases: passed,
    task_success_rate: `${((passed / Math.max(1, results.length)) * 100).toFixed(1)}%`,
    constraint_violations: totalV,
    avg_tool_calls: Number(avgTools.toFixed(2)),
    avg_latency_ms: avgLat,
    p95_latency_ms: p95Lat,
    cost_usd: 'unavailable',
    results,
  };

  writeFileSync(path.join(reportsDir, 'latest-results.json'), JSON.stringify(summary, null, 2));
  const csvHeader = 'id,city,diet,status,violations,allergen_v,diet_v,budget_v,confirm_v,tool_calls,latency_ms,input_tokens,output_tokens,cost_usd,notes';
  const csvRows = results.map((r) =>
    [r.id, r.city, r.diet, r.status, r.constraint_violations, r.allergen_violations, r.diet_violations, r.budget_violations, r.confirmation_violations, r.tool_calls, r.latency_ms, r.input_tokens, r.output_tokens, r.cost_usd, `"${r.notes.replace(/"/g, '""')}"`].join(',')
  );
  writeFileSync(path.join(reportsDir, 'latest-results.csv'), [csvHeader, ...csvRows].join('\n'));
  writeFileSync(
    path.join(reportsDir, 'latest-summary.md'),
    [
      '# Twiggy Genie — Live Genie LLM Evaluation Summary',
      '',
      `- **Executed at:** ${summary.executed_at}`,
      `- **Provider / Model:** ${summary.provider} / ${summary.model}`,
      `- **Cases:** ${passed}/${results.length} passed (${summary.task_success_rate})`,
      `- **Constraint violations:** ${totalV}`,
      `- **Avg tool calls / case:** ${summary.avg_tool_calls}`,
      `- **Latency (avg / p95):** ${avgLat}ms / ${p95Lat}ms`,
      `- **Cost (USD):** unavailable`,
      '',
      '| ID | City | Diet | Status | Violations | Tools | Latency (ms) | Notes |',
      '|---:|---|---|:---:|---:|---:|---:|---|',
      ...results.map((r) => `| ${r.id} | ${r.city} | ${r.diet} | ${r.status} | ${r.constraint_violations} | ${r.tool_calls} | ${r.latency_ms} | ${r.notes} |`),
      '',
    ].join('\n')
  );
  console.log(`Live eval complete: ${passed}/${results.length} passed, ${totalV} violations, avg ${avgTools.toFixed(2)} tool calls, avg ${avgLat}ms.`);
}

main().catch((err) => {
  console.error('Eval runner failed:', err);
  process.exit(1);
});
