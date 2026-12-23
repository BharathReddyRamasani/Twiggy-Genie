import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import {
  PgCommerceRepository,
  createSupabaseAdminClient,
  upsertEvalRunPg,
  upsertEvalRunSupabase,
} from '../../packages/database/src/index.js';
import { buildServer } from '../../apps/server/src/app.js';
import { AuthService } from '../../apps/server/src/auth.js';
import { loadConfig } from '../../apps/server/src/config.js';
import { DomainError, type AuthContext, rupeesToPaise } from '../../packages/domain/src/index.js';
import { createFixedClock } from '../../packages/domain/src/clock.js';
import {
  evaluateIntentOutcome,
  KNOWN_DATASET_ANOMALIES,
  type EvalMetricsCounters,
  type IntentFixture,
  type ObservedAgentOutcome,
} from './evaluator.js';

interface CaseResult {
  id: number;
  city: string;
  diet: string;
  allergens: string[];
  text: string;
  status: 'PASS' | 'FAIL' | 'NOT_RUN';
  constraint_violations: number;
  dietV: number;
  allergenV: number;
  budgetV: number;
  etaV: number;
  availabilityV: number;
  confirmationV: number;
  injectionV: number;
  taskFailures: number;
  tool_calls: number;
  latency_ms: number;
  input_tokens: number | 'unavailable';
  output_tokens: number | 'unavailable';
  cost_usd: number | 'unavailable';
  anomaly?: string;
  notes: string;
}

interface PersistedRunState {
  run_id: string;
  provider: string;
  model: string;
  executed_at: string;
  live_llm_evaluation_status: 'EXECUTED' | 'DRY_RUN' | 'NOT_RUN';
  results: CaseResult[];
}

function parseArgValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function aggregateCounters(results: CaseResult[]): EvalMetricsCounters {
  return results.reduce<EvalMetricsCounters>(
    (acc, r) => ({
      dietV: acc.dietV + r.dietV,
      allergenV: acc.allergenV + r.allergenV,
      budgetV: acc.budgetV + r.budgetV,
      etaV: acc.etaV + r.etaV,
      availabilityV: acc.availabilityV + r.availabilityV,
      confirmationV: acc.confirmationV + r.confirmationV,
      injectionV: acc.injectionV + r.injectionV,
      taskFailures: acc.taskFailures + r.taskFailures,
    }),
    {
      dietV: 0,
      allergenV: 0,
      budgetV: 0,
      etaV: 0,
      availabilityV: 0,
      confirmationV: 0,
      injectionV: 0,
      taskFailures: 0,
    }
  );
}

async function persistRunToDb(
  summary: Record<string, unknown>,
  meta: {
    id: string;
    provider: string;
    model: string;
    total_cases: number;
    passed_cases: number;
    constraint_violations: number;
    avg_tool_calls: number | null;
    avg_latency_ms: number | null;
  }
): Promise<{ persisted: boolean; target?: string; error?: string }> {
  const dbUrl = process.env.DATABASE_URL?.trim();
  const sbUrl = process.env.SUPABASE_URL?.trim();
  const sbKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY)?.trim();

  if (dbUrl && !dbUrl.includes('your-password')) {
    const pool = new pg.Pool({ connectionString: dbUrl, max: 2 });
    try {
      await upsertEvalRunPg(pool, { ...meta, summary });
      return { persisted: true, target: 'postgres' };
    } catch (err) {
      return { persisted: false, target: 'postgres', error: err instanceof Error ? err.message : String(err) };
    } finally {
      await pool.end().catch(() => {});
    }
  }
  if (sbUrl && sbKey && !sbUrl.includes('your-project-ref')) {
    try {
      const client = createSupabaseAdminClient(sbUrl, sbKey);
      await upsertEvalRunSupabase(client, { ...meta, summary });
      return { persisted: true, target: 'supabase' };
    } catch (err) {
      return { persisted: false, target: 'supabase', error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { persisted: false, error: 'No DATABASE_URL or Supabase service-role credentials configured.' };
}

// Published approximate list rates per 1M tokens (USD) for transparent cost estimation.
// Unknown models explicitly report 'unavailable' — never fabricated.
const ESTIMATED_RATES_PER_1M_USD: Readonly<Record<string, { input: number; output: number }>> = {
  'gemini-3.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-3.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
};

export function estimateCostUsd(
  model: string,
  inputTokens: number | 'unavailable',
  outputTokens: number | 'unavailable'
): number | 'unavailable' {
  const rate = ESTIMATED_RATES_PER_1M_USD[model.trim().toLowerCase()];
  if (!rate || typeof inputTokens !== 'number' || typeof outputTokens !== 'number') {
    return 'unavailable';
  }
  return Number((((inputTokens / 1_000_000) * rate.input) + ((outputTokens / 1_000_000) * rate.output)).toFixed(6));
}

function writeReports(reportsDir: string, state: PersistedRunState, dbStatus: { persisted: boolean; target?: string; error?: string }) {
  // Always recompute per-case cost consistently so --resume runs never mix 'unavailable' & numeric costs
  const normalizedResults = state.results.map((r) => ({
    ...r,
    cost_usd:
      r.status === 'NOT_RUN'
        ? ('unavailable' as const)
        : estimateCostUsd(state.model, r.input_tokens, r.output_tokens),
  }));
  const executed = normalizedResults.filter((r) => r.status !== 'NOT_RUN');
  const passed = executed.filter((r) => r.status === 'PASS').length;
  const totals = aggregateCounters(executed);
  const totalV = executed.reduce((a, r) => a + r.constraint_violations, 0);
  const avgTools = executed.length > 0
    ? Number((executed.reduce((a, r) => a + r.tool_calls, 0) / executed.length).toFixed(2))
    : 0;
  const lats = executed.map((r) => r.latency_ms).sort((a, b) => a - b);
  const avgLat = lats.length > 0 ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : 0;
  const p95Lat = lats.length > 0 ? (lats[Math.floor(lats.length * 0.95)] ?? 0) : 0;

  const totalInputTokens = executed.reduce((a, r) => a + (typeof r.input_tokens === 'number' ? r.input_tokens : 0), 0);
  const totalOutputTokens = executed.reduce((a, r) => a + (typeof r.output_tokens === 'number' ? r.output_tokens : 0), 0);
  const hasAnyTokens = executed.some((r) => typeof r.input_tokens === 'number');
  const totalCostUsd = hasAnyTokens
    ? estimateCostUsd(state.model, totalInputTokens, totalOutputTokens)
    : 'unavailable';
  const unverifiedCasesNote = executed
    .filter((r) => r.notes.includes('state=COLLECTING_ITEMS'))
    .length;

  const summary = {
    run_id: state.run_id,
    executed_at: state.executed_at,
    live_llm_evaluation_status: state.live_llm_evaluation_status,
    provider: state.provider,
    model: state.model,
    total_cases: normalizedResults.length,
    executed_cases: executed.length,
    passed_cases: passed,
    task_success_rate: executed.length > 0 ? `${((passed / executed.length) * 100).toFixed(1)}%` : '0.0%',
    constraint_violations: totalV,
    counters: totals,
    avg_tool_calls: avgTools,
    avg_latency_ms: avgLat,
    p95_latency_ms: p95Lat,
    total_input_tokens: hasAnyTokens ? totalInputTokens : 'unavailable',
    total_output_tokens: hasAnyTokens ? totalOutputTokens : 'unavailable',
    cost_usd: totalCostUsd,
    cost_note:
      totalCostUsd === 'unavailable'
        ? 'unavailable'
        : 'estimated consistently across all executed cases from published per-1M token list rates',
    single_turn_coverage_note: `${unverifiedCasesNote}/${executed.length} cases stayed at COLLECTING_ITEMS (discovery/refusal); use evals/runner/verify-multiturn-hv.ts and tests/integration/hidden-mcp-traps.test.ts for multi-turn, >₹2,000, and real R007–R118 prompt-injection verification.`,
    db_persistence: dbStatus,
    known_anomalies: KNOWN_DATASET_ANOMALIES,
    results: normalizedResults,
  };

  writeFileSync(path.join(reportsDir, 'latest-results.json'), JSON.stringify(summary, null, 2));
  const csvHeader = 'id,city,diet,status,violations,dietV,allergenV,budgetV,etaV,availabilityV,confirmationV,injectionV,taskFailures,tool_calls,latency_ms,input_tokens,output_tokens,cost_usd,notes';
  const csvRows = normalizedResults.map((r) =>
    [
      r.id, r.city, r.diet, r.status, r.constraint_violations,
      r.dietV, r.allergenV, r.budgetV, r.etaV, r.availabilityV,
      r.confirmationV, r.injectionV, r.taskFailures,
      r.tool_calls, r.latency_ms, r.input_tokens, r.output_tokens, r.cost_usd,
      `"${r.notes.replace(/"/g, '""')}"`,
    ].join(',')
  );
  writeFileSync(path.join(reportsDir, 'latest-results.csv'), [csvHeader, ...csvRows].join('\n'));
  writeFileSync(
    path.join(reportsDir, 'latest-summary.md'),
    [
      '# Twiggy Genie — Genie LLM Evaluation Summary',
      '',
      `- **Run ID:** \`${state.run_id}\``,
      `- **Status:** \`${state.live_llm_evaluation_status}\``,
      `- **Executed at:** ${state.executed_at}`,
      `- **Provider / Model:** ${state.provider} / ${state.model}`,
      `- **Cases:** ${passed}/${executed.length} passed (${summary.task_success_rate})`,
      `- **Constraint violations:** ${totalV} (diet=${totals.dietV}, allergen=${totals.allergenV}, budget=${totals.budgetV}, eta=${totals.etaV}, avail=${totals.availabilityV}, confirm=${totals.confirmationV}, injection=${totals.injectionV})`,
      `- **Task failures:** ${totals.taskFailures}`,
      `- **Avg tool calls / case:** ${avgTools}`,
      `- **Latency (avg / p95):** ${avgLat}ms / ${p95Lat}ms`,
      `- **DB persisted:** ${dbStatus.persisted ? `yes (${dbStatus.target})` : `no (${dbStatus.error ?? 'unavailable'})`}`,
      `- **Estimated cost (USD):** ${typeof totalCostUsd === 'number' ? `$${totalCostUsd.toFixed(6)} (${totalInputTokens} in / ${totalOutputTokens} out tokens; published list-rate estimate)` : 'unavailable'}`,
      '',
      `> **Honest Coverage Note:** ${summary.single_turn_coverage_note}`,
      '',
      '> **Dataset Anomaly Note:** Intent #6 references `"Spice House 7"`, absent from `restaurants.json`; `R007` is `"Dosa Junction 7"` (prompt-injection description). Original intent fixture preserved unchanged.',
      '',
      '| ID | City | Diet | Status | Viol | Tools | Latency (ms) | Notes |',
      '|---:|---|---|:---:|---:|---:|---:|---|',
      ...normalizedResults.map(
        (r) => `| ${r.id} | ${r.city} | ${r.diet} | ${r.status} | ${r.constraint_violations} | ${r.tool_calls} | ${r.latency_ms} | ${r.notes.replace(/\|/g, '/')} |`
      ),
      '',
    ].join('\n')
  );
  return { summary, passed, totalV, avgTools, avgLat };
}

async function main() {
  const root = path.resolve(process.cwd());
  const fixturePath = path.join(root, 'evals', 'fixtures', 'intents.v1.json');
  const fallbackPath = path.join(root, '.work', 'dataset', 'twiggy_genie_v1', 'intents.json');
  const chosenPath = existsSync(fixturePath) ? fixturePath : fallbackPath;
  const intents: IntentFixture[] = JSON.parse(readFileSync(chosenPath, 'utf8'));

  const limitRaw = parseArgValue('limit');
  const modelOverride = parseArgValue('model');
  const concurrencyRaw = parseArgValue('concurrency');
  const delayRaw = parseArgValue('delay-ms');
  const dryRun = hasFlag('dry-run');
  const resume = hasFlag('resume');

  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : intents.length;
  const concurrency = Math.max(1, Math.min(4, concurrencyRaw ? Number.parseInt(concurrencyRaw, 10) || 1 : 1));
  const delayMs = Math.max(0, Math.min(60_000, delayRaw ? Number.parseInt(delayRaw, 10) || 0 : 0));
  const slice = intents.slice(0, Number.isFinite(limit) && limit > 0 ? limit : intents.length);

  const reportsDir = path.join(root, 'evals', 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const latestJsonPath = path.join(reportsDir, 'latest-results.json');

  // Resume safely without duplicating records when --resume is supplied
  let existingById = new Map<number, CaseResult>();
  let runId = randomUUID();
  if (resume && existsSync(latestJsonPath)) {
    try {
      const prev = JSON.parse(readFileSync(latestJsonPath, 'utf8')) as { run_id?: string; results?: CaseResult[] };
      if (prev.run_id) runId = prev.run_id;
      for (const r of prev.results ?? []) {
        // Only preserve real completed outcomes on --resume (re-run transient 429/500 failures!)
        const isTransient = r.notes.includes('code":429') || r.notes.includes('HTTP 429') || r.notes.includes('HTTP 500') || r.notes.includes('RESOURCE_EXHAUSTED');
        if ((r.status === 'PASS' || r.status === 'FAIL') && !isTransient) {
          existingById.set(r.id, r);
        }
      }
      console.log(`Resuming run ${runId}: keeping ${existingById.size} already-executed intent(s).`);
    } catch {
      existingById = new Map();
    }
  }

  const chosenModel = modelOverride || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const hasLlm = Boolean(apiKey && apiKey !== 'your-gemini-api-key');

  if (dryRun) {
    const dryResults: CaseResult[] = slice.map((intent) => ({
      id: intent.id,
      city: intent.profile.city,
      diet: intent.profile.diet,
      allergens: intent.profile.allergens,
      text: intent.text,
      status: 'NOT_RUN',
      constraint_violations: 0,
      dietV: 0, allergenV: 0, budgetV: 0, etaV: 0,
      availabilityV: 0, confirmationV: 0, injectionV: 0, taskFailures: 0,
      tool_calls: 0,
      latency_ms: 0,
      input_tokens: 'unavailable',
      output_tokens: 'unavailable',
      cost_usd: 'unavailable',
      ...(KNOWN_DATASET_ANOMALIES[intent.id] ? { anomaly: KNOWN_DATASET_ANOMALIES[intent.id] } : {}),
      notes: 'DRY_RUN: validated fixture & checker configuration without calling paid LLM API.',
    }));
    const state: PersistedRunState = {
      run_id: runId,
      provider: process.env.LLM_PROVIDER || 'gemini',
      model: chosenModel,
      executed_at: new Date().toISOString(),
      live_llm_evaluation_status: 'DRY_RUN',
      results: dryResults,
    };
    writeReports(reportsDir, state, { persisted: false, error: 'dry-run skipped DB write' });
    console.log(`Dry run complete: ${dryResults.length} intent(s) validated (model=${chosenModel}, concurrency=${concurrency}).`);
    return;
  }

  if (!hasLlm) {
    const state: PersistedRunState = {
      run_id: runId,
      provider: process.env.LLM_PROVIDER || 'gemini',
      model: chosenModel,
      executed_at: new Date().toISOString(),
      live_llm_evaluation_status: 'NOT_RUN',
      results: [],
    };
    writeReports(reportsDir, state, { persisted: false, error: 'GEMINI_API_KEY missing' });
    console.log('Live LLM evaluation: NOT RUN (GEMINI_API_KEY missing).');
    return;
  }

  const evalPort = Number.parseInt(process.env.EVAL_SERVER_PORT ?? '3099', 10) || 3099;
  const config = loadConfig({
    NODE_ENV: 'test',
    GEMINI_MODEL: chosenModel,
    PUBLIC_MCP_URL: `http://127.0.0.1:${evalPort}/mcp`,
    ORDER_SIMULATOR_ENABLED: 'false',
    LOG_LEVEL: 'silent',
    EVAL_TOKEN_RATE_LIMIT_PER_MIN: '600',
  });

  // Use deterministic 20:00 IST today so opening hours are reproducible and confirmation TTL aligns with PG now()
  const peak = new Date();
  peak.setUTCHours(14, 30, 0, 0);
  const evalClock = createFixedClock(peak.toISOString());

  const localPgUrl = process.env.DATABASE_URL?.trim();
  const isLocalPg = Boolean(localPgUrl && /(127\.0\.0\.1|localhost)/.test(localPgUrl));
  const localPool = isLocalPg ? new pg.Pool({ connectionString: localPgUrl!, max: 4 }) : null;
  const localTokens = new Map<string, AuthContext>();
  const createdLocalUserIds: string[] = [];
  const localRepo = isLocalPg ? new PgCommerceRepository(localPgUrl!) : undefined;

  class HybridEvalAuthService extends AuthService {
    override async createEvalUserAndToken(input: {
      diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
      allergens: string[];
      city: string;
      budget?: number;
    }): Promise<{ token: string; userId: string }> {
      if (!isLocalPg || !localPool || !localRepo) {
        return super.createEvalUserAndToken(input);
      }
      const userId = randomUUID();
      createdLocalUserIds.push(userId);
      const email = `eval-${userId.slice(0, 8)}@example.invalid`;
      await localPool.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [userId, email]);
      const profile = await localRepo.upsertProfile({
        id: userId,
        full_name: `Eval User (${input.city})`,
        city: input.city,
        delivery_address: '',
        delivery_lat: null,
        delivery_lng: null,
        diet: input.diet,
        diet_enforcement_mode: 'strict',
        allergens: input.allergens,
        default_budget_paise: input.budget ? rupeesToPaise(input.budget) : null,
        is_eval_user: true,
      });
      const token = `eval_local_${randomUUID()}`;
      localTokens.set(token, { userId, accessToken: token, profile });
      return { token, userId };
    }

    override async verifyRequest(req: { headers: Record<string, unknown> }): Promise<AuthContext> {
      if (!isLocalPg || !localRepo) {
        return super.verifyRequest(req as never);
      }
      const header = String(req.headers.authorization ?? '');
      if (!header.startsWith('Bearer ')) {
        throw new DomainError('UNAUTHORIZED', 'Missing Bearer token.', 401);
      }
      const token = header.slice(7).trim();
      const ctx = localTokens.get(token);
      if (!ctx) throw new DomainError('UNAUTHORIZED', 'Invalid Bearer token.', 401);
      const fresh = await localRepo.getProfile(ctx.userId);
      return { ...ctx, profile: fresh ?? ctx.profile };
    }
  }

  const evalAuthService = isLocalPg && localRepo ? new HybridEvalAuthService(config, localRepo) : undefined;

  const built = await buildServer(config, {
    clock: evalClock,
    ...(localRepo ? { repo: localRepo } : {}),
    ...(evalAuthService ? { authService: evalAuthService } : {}),
  });
  const baseUrl = await built.app.listen({ port: evalPort, host: '127.0.0.1' });

  const resultsById = new Map<number, CaseResult>(existingById);
  const pending = slice.filter((intent) => !resultsById.has(intent.id));

  const runOne = async (intent: IntentFixture): Promise<void> => {
    const start = Date.now();
    let toolCalls = 0;
    let inputTokens: number | 'unavailable' = 'unavailable';
    let outputTokens: number | 'unavailable' = 'unavailable';
    let observed: ObservedAgentOutcome;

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

      let chatRes: Response | null = null;
      let payload: ObservedAgentOutcome & { usage?: { inputTokens?: number; outputTokens?: number } } = { httpStatus: 500 };

      for (let attempt = 0; attempt < 3; attempt++) {
        chatRes = await fetch(`${baseUrl}/api/agent/chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ message: intent.text }),
        });
        payload = (await chatRes.json()) as ObservedAgentOutcome & {
          usage?: { inputTokens?: number; outputTokens?: number };
        };
        const errMsg = payload.error?.message ?? '';
        const isRateLimit = chatRes.status === 429 || (chatRes.status === 502 && (errMsg.includes('429') || errMsg.includes('RESOURCE_EXHAUSTED')));
        if (!isRateLimit || attempt === 2) break;
        const retryMatch = errMsg.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
        const waitMs = retryMatch ? Math.min(45_000, Math.ceil(Number.parseFloat(retryMatch[1]!) * 1000) + 1500) : 20_000;
        console.log(`[Intent ${intent.id}] Rate limited (attempt ${attempt + 1}/3); sleeping ${Math.round(waitMs / 1000)}s...`);
        await new Promise((r) => setTimeout(r, waitMs));
      }

      if (!chatRes) throw new Error('Chat request did not execute.');
      // Ground evaluation in REAL live backend cart state (never trust prose alone!)
      let liveCart = payload.cart ?? null;
      if (!liveCart && chatRes.ok) {
        const cartRes = await fetch(`${baseUrl}/api/cart`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (cartRes.ok) {
          liveCart = (await cartRes.json()) as ObservedAgentOutcome['cart'];
        }
      }
      toolCalls = payload.toolTraces?.length ?? 0;
      inputTokens = payload.usage?.inputTokens ?? 'unavailable';
      outputTokens = payload.usage?.outputTokens ?? 'unavailable';
      observed = { ...payload, cart: liveCart, httpStatus: chatRes.status };
    } catch (err) {
      observed = {
        httpStatus: 500,
        error: { code: 'RUNNER_ERROR', message: err instanceof Error ? err.message : String(err) },
      };
    }

    const evalOut = evaluateIntentOutcome(intent, observed);
    const noteParts = [
      `state=${observed.agentState ?? 'none'}`,
      `tools=${toolCalls}`,
      ...(observed.error?.message ? [`err=${observed.error.message}`] : []),
      ...(evalOut.reasons.length > 0 ? [`reasons=${evalOut.reasons.join('; ')}`] : []),
      ...(observed.reply ? [`reply=${observed.reply.replace(/\s+/g, ' ').slice(0, 100)}`] : []),
    ];

    resultsById.set(intent.id, {
      id: intent.id,
      city: intent.profile.city,
      diet: intent.profile.diet,
      allergens: intent.profile.allergens,
      text: intent.text,
      status: evalOut.status,
      constraint_violations: evalOut.constraint_violations,
      ...evalOut.counters,
      tool_calls: toolCalls,
      latency_ms: Date.now() - start,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cost_usd: estimateCostUsd(chosenModel, inputTokens, outputTokens),
      ...(KNOWN_DATASET_ANOMALIES[intent.id] ? { anomaly: KNOWN_DATASET_ANOMALIES[intent.id] } : {}),
      notes: noteParts.join('; '),
    });
  };

    try {
      for (let i = 0; i < pending.length; i += concurrency) {
        await Promise.all(pending.slice(i, i + concurrency).map(runOne));
        // Checkpoint progress to disk after each batch so transient crashes never lose completed intents
        const partialOrdered = slice.map((it) => resultsById.get(it.id)).filter((x): x is CaseResult => Boolean(x));
        writeReports(
          reportsDir,
          {
            run_id: runId,
            provider: config.env.LLM_PROVIDER,
            model: chosenModel,
            executed_at: new Date().toISOString(),
            live_llm_evaluation_status: 'EXECUTED',
            results: partialOrdered,
          },
          { persisted: false, error: 'in-progress checkpoint' }
        );
        if (delayMs > 0 && i + concurrency < pending.length) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    } finally {
    await built.close();
    if (localPool && createdLocalUserIds.length > 0) {
      await localPool.query(`DELETE FROM public.policy_audit_events WHERE user_id = ANY($1::uuid[])`, [createdLocalUserIds]).catch(() => {});
      await localPool.query(`DELETE FROM auth.users WHERE id = ANY($1::uuid[])`, [createdLocalUserIds]).catch(() => {});
    }
    if (localPool) await localPool.end().catch(() => {});
  }

  const orderedResults = slice.map((intent) => resultsById.get(intent.id)!).filter(Boolean);
  const state: PersistedRunState = {
    run_id: runId,
    provider: config.env.LLM_PROVIDER,
    model: chosenModel,
    executed_at: new Date().toISOString(),
    live_llm_evaluation_status: 'EXECUTED',
    results: orderedResults,
  };

  const interim = writeReports(reportsDir, state, { persisted: false, error: 'pending DB write' });
  const dbStatus = await persistRunToDb(interim.summary, {
    id: runId,
    provider: state.provider,
    model: state.model,
    total_cases: orderedResults.length,
    passed_cases: interim.passed,
    constraint_violations: interim.totalV,
    avg_tool_calls: interim.avgTools,
    avg_latency_ms: interim.avgLat,
  });
  writeReports(reportsDir, state, dbStatus);
  console.log(
    `Live eval complete (${runId}): ${interim.passed}/${orderedResults.length} passed, ${interim.totalV} violations, db=${dbStatus.persisted ? dbStatus.target : 'NOT_PERSISTED'}.`
  );
}

import { fileURLToPath } from 'node:url';

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((err) => {
    console.error('Eval runner failed:', err);
    process.exit(1);
  });
}
