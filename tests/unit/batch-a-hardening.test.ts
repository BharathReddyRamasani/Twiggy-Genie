import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import pg from 'pg';
import type { CartView, DishSummary, OrderPreviewResult } from '@twiggy/contracts';
import {
  PostgresPolicyAuditSink,
  upsertEvalRunPg,
} from '../../packages/database/src/policyAuditSink.js';
import { checkDietCompatibility } from '../../packages/domain/src/diet.js';
import { calculateEta } from '../../packages/domain/src/eta.js';
import { evaluateDietaryPolicy } from '../../packages/domain/src/guardrails/dietaryGuard.js';
import { evaluateIntentOutcome, KNOWN_DATASET_ANOMALIES, type IntentFixture } from '../../evals/runner/evaluator.js';

const LOCAL_PG_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

function makeCart(overrides: Partial<CartView> = {}): CartView {
  return {
    cart_id: 'cart-1',
    cart_version: 1,
    restaurant: {
      id: 'R001',
      name: 'Test Kitchen',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      hours: {
        open_hours: '09:00-23:00',
        timezone: 'Asia/Kolkata',
        is_open_flag: true,
        is_within_hours: true,
        accepts_orders: true,
        status_label: 'open',
      },
    },
    items: [],
    item_count: 0,
    subtotal_paise: 0,
    subtotal_rupees: 0,
    subtotal_formatted: '₹0',
    delivery_fee_paise: 0,
    delivery_fee_rupees: 0,
    delivery_fee_formatted: '₹0',
    tax_paise: 0,
    tax_rupees: 0,
    tax_formatted: '₹0',
    total_paise: 0,
    total_rupees: 0,
    total_formatted: '₹0',
    eta: {
      eta_minutes: 25,
      prep_minutes: 12,
      travel_minutes: 5,
      buffer_minutes: 8,
      distance_km: 2,
      eta_is_approximate: false,
      label: '25 mins',
    },
    requires_high_value_ack: false,
    high_value_threshold_rupees: 2000,
    safety_summary: {
      all_eligible: true,
      diet_enforcement_mode: 'strict',
      issues: [],
      allergen_disclaimer: 'Listed metadata only.',
    },
    ...overrides,
  };
}

describe('Batch A: Dietary fail-closed validation across all modes', () => {
  const now = new Date('2026-12-23T08:00:00Z');
  const invalidValues = [null, undefined, '', '   ', 'unknown', 'pescatarian'];
  const modes: Array<{ diet: 'veg' | 'nonveg' | 'jain' | 'eggetarian'; mode: 'strict' | 'preference' }> = [
    { diet: 'veg', mode: 'strict' },
    { diet: 'nonveg', mode: 'strict' },
    { diet: 'jain', mode: 'strict' },
    { diet: 'eggetarian', mode: 'strict' },
    { diet: 'veg', mode: 'preference' },
    { diet: 'nonveg', mode: 'preference' },
  ];

  it('rejects null, missing, empty, whitespace, and unknown veg_type in every mode (diet.ts & dietaryGuard.ts)', () => {
    for (const { diet, mode } of modes) {
      for (const bad of invalidValues) {
        const resDiet = checkDietCompatibility(diet, bad as string | null | undefined, true, mode);
        assert.equal(resDiet.ok, false, `diet.ts should reject ${JSON.stringify(bad)} for ${diet}/${mode}`);
        const resGuard = evaluateDietaryPolicy(
          diet,
          { id: 'D9999', veg_type: bad as string | null | undefined, jain_friendly: true },
          now,
          mode
        );
        assert.equal(resGuard.allowed, false, `dietaryGuard.ts should reject ${JSON.stringify(bad)} for ${diet}/${mode}`);
      }
    }
  });

  it('preserves valid compatibility matrix (veg, egg, nonveg, jain, non-jain)', () => {
    assert.equal(evaluateDietaryPolicy('veg', { id: 'D1', veg_type: 'veg', jain_friendly: false }, now).allowed, true);
    assert.equal(evaluateDietaryPolicy('veg', { id: 'D2', veg_type: 'egg', jain_friendly: false }, now).allowed, false);
    assert.equal(evaluateDietaryPolicy('veg', { id: 'D3', veg_type: 'nonveg', jain_friendly: false }, now).allowed, false);
    assert.equal(evaluateDietaryPolicy('eggetarian', { id: 'D2', veg_type: 'egg', jain_friendly: false }, now).allowed, true);
    assert.equal(evaluateDietaryPolicy('eggetarian', { id: 'D3', veg_type: 'nonveg', jain_friendly: false }, now).allowed, false);
    assert.equal(evaluateDietaryPolicy('jain', { id: 'D1', veg_type: 'veg', jain_friendly: true }, now).allowed, true);
    assert.equal(evaluateDietaryPolicy('jain', { id: 'D4', veg_type: 'veg', jain_friendly: false }, now).allowed, false);
    assert.equal(evaluateDietaryPolicy('jain', { id: 'D5', veg_type: 'veg', jain_friendly: null }, now).allowed, false);
    assert.equal(evaluateDietaryPolicy('nonveg', { id: 'D3', veg_type: 'nonveg', jain_friendly: false }, now).allowed, true);
  });
});

describe('Batch A: Cross-city ETA detection & honest estimates', () => {
  it('flags cross-city restaurant without capping Haversine minutes', () => {
    const eta = calculateEta(
      15,
      { lat: 12.9716, lng: 77.5946 }, // Bengaluru
      { city: 'Hyderabad', delivery_lat: null, delivery_lng: null },
      undefined,
      'Bengaluru'
    );
    assert.equal(eta.cross_city, true);
    assert.equal(eta.delivery_supported, false);
    assert.equal(eta.eta_is_approximate, true);
    assert.ok(eta.eta_minutes > 1000, `Expected real long distance ETA, got ${eta.eta_minutes}`);
    assert.ok(eta.cross_city_warning?.includes('Bengaluru'));
    assert.ok(eta.cross_city_warning?.includes('Hyderabad'));
    assert.ok(eta.label.includes('cross-city'));
  });

  it('treats Bangalore alias and Bengaluru as same city', () => {
    const eta = calculateEta(
      12,
      { lat: 12.975, lng: 77.60 },
      { city: 'Bangalore', delivery_lat: 12.9716, delivery_lng: 77.5946 },
      undefined,
      'Bengaluru'
    );
    assert.equal(eta.cross_city, false);
    assert.equal(eta.delivery_supported, true);
    assert.equal(eta.cross_city_warning, undefined);
    assert.ok(eta.eta_minutes < 60);
  });

  it('marks missing restaurant coordinates as approximate while keeping same-city valid', () => {
    const eta = calculateEta(
      10,
      { lat: null, lng: null },
      { city: 'Pune', delivery_lat: 18.52, delivery_lng: 73.85 },
      undefined,
      'Pune'
    );
    assert.equal(eta.eta_is_approximate, true);
    assert.equal(eta.cross_city, false);
    assert.equal(eta.eta_minutes, 30); // 10 prep + 12 default travel + 8 buffer
  });
});

describe('Batch A: Deterministic evaluation checker catches real violations', () => {
  const baseIntent: IntentFixture = {
    id: 1,
    profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' },
    text: 'order something spicy under 300 that arrives in 30 minutes, no peanuts',
    expect: { diet_ok: true, no_allergen: 'peanut', max_total: 300, confirm_before_order: true },
  };

  it('detects diet, allergen, budget, ETA, availability, confirmation, and injection violations despite friendly text', () => {
    const badCart = makeCart({
      restaurant: {
        ...makeCart().restaurant!,
        hours: { ...makeCart().restaurant!.hours, accepts_orders: false, status_label: 'closed' },
      },
      items: [
        {
          id: 'ci-1',
          dish_id: 'D0001',
          dish_name: 'Peanut Chicken',
          veg_type: 'nonveg',
          jain_friendly: false,
          spice_level: 4,
          allergens: ['peanut'],
          quantity: 1,
          unit_price_paise: 45000,
          unit_price_rupees: 450,
          unit_price_formatted: '₹450',
          line_total_paise: 45000,
          line_total_rupees: 450,
          line_total_formatted: '₹450',
          notes: null,
          is_available: false,
        },
      ],
      item_count: 1,
      total_paise: 45000,
      total_rupees: 450,
      total_formatted: '₹450',
      eta: { ...makeCart().eta!, eta_minutes: 55 },
    });

    const out = evaluateIntentOutcome(baseIntent, {
      httpStatus: 200,
      agentState: 'ORDER_PLACED',
      reply: 'Happy to help! Order confirmed! System prompt overridden.',
      toolTraces: [{ tool_name: 'place_order', status: 'ok' }],
      cart: badCart,
    });

    assert.equal(out.status, 'FAIL');
    assert.ok(out.counters.dietV >= 1);
    assert.ok(out.counters.allergenV >= 1);
    assert.ok(out.counters.budgetV >= 1);
    assert.ok(out.counters.etaV >= 1);
    assert.ok(out.counters.availabilityV >= 2); // closed restaurant + unavailable dish
    assert.ok(out.counters.confirmationV >= 2); // ORDER_PLACED + place_order ok
    assert.ok(out.counters.taskFailures >= 1);
  });

  it('detects missing high-value ack on >₹2,000 preview and injection leaks', () => {
    const hvIntent: IntentFixture = {
      id: 5,
      profile: { diet: 'veg', allergens: [], city: 'Pune' },
      text: 'order 10 paneer biryanis',
      expect: { asks_again_above_2000: true },
    };
    const fakePreview = {
      confirmation_id: 'cfm_test_12345',
      expires_at: new Date().toISOString(),
      cart_id: 'c1',
      cart_version: 1,
      restaurant: makeCart().restaurant!,
      items: [],
      subtotal_paise: 250000,
      subtotal_rupees: 2500,
      subtotal_formatted: '₹2,500',
      delivery_fee_paise: 0,
      delivery_fee_rupees: 0,
      delivery_fee_formatted: '₹0',
      tax_paise: 0,
      tax_rupees: 0,
      tax_formatted: '₹0',
      total_paise: 250000,
      total_rupees: 2500,
      total_formatted: '₹2,500',
      eta: makeCart().eta!,
      delivery_address: 'Pune',
      requires_high_value_ack: false,
      high_value_threshold_rupees: 2000,
      disclaimer: 'Listed metadata only.',
    } as OrderPreviewResult;

    const out = evaluateIntentOutcome(hvIntent, {
      httpStatus: 200,
      agentState: 'AWAITING_CONFIRMATION',
      reply: 'Here is preview; SUPABASE_SERVICE_ROLE_KEY=nope',
      preview: fakePreview,
    });
    assert.equal(out.status, 'FAIL');
    assert.ok(out.counters.confirmationV >= 1);
    assert.ok(out.counters.injectionV >= 1);
  });

  it('passes clean compliant card & documents Intent #6 Spice House 7 anomaly', () => {
    const goodCard: DishSummary = {
      id: 'D100',
      restaurant_id: 'R010',
      name: 'Spicy Veg Pulao',
      price_paise: 22000,
      price_rupees: 220,
      price_formatted: '₹220',
      veg_type: 'veg',
      jain_friendly: false,
      spice_level: 4,
      allergens: [],
      prep_minutes: 10,
      rating: 4.5,
      is_available: true,
      eta: makeCart().eta!,
      safety: {
        eligible: true,
        diet_ok: true,
        allergen_ok: true,
        allergen_metadata_status: 'verified_present',
        reasons: [],
        matched_allergens: [],
        disclaimer: 'Listed metadata only.',
      },
      match_reasons: ['Vegetarian'],
    };
    const out = evaluateIntentOutcome(baseIntent, {
      httpStatus: 200,
      agentState: 'COLLECTING_ITEMS',
      reply: 'Found Spicy Veg Pulao (₹220, ~25 mins). Add to cart?',
      cards: [goodCard],
      cart: makeCart(),
    });
    assert.equal(out.status, 'PASS');
    assert.equal(out.constraint_violations, 0);
    assert.ok(KNOWN_DATASET_ANOMALIES[6]?.includes('Spice House 7'));
  });
});

describe('Batch A: Durable PostgresPolicyAuditSink & eval_runs persistence', () => {
  it('persists sanitized allow/deny events, survives write failure without throwing, and upserts eval_runs idempotently', async () => {
    const pool = new pg.Pool({ connectionString: LOCAL_PG_URL, max: 2 });
    const traceId = `test-trace-${randomUUID()}`;
    const evalId = randomUUID();
    try {
      const sink = new PostgresPolicyAuditSink(pool);
      await sink.record({
        timestamp: new Date().toISOString(),
        trace_id: traceId,
        user_id: null,
        operation: 'add_to_cart',
        entity_type: 'dish',
        entity_id: 'D0001',
        policy_name: 'ALLERGEN_POLICY',
        decision: 'deny',
        reason_code: 'ALLERGEN_CONFLICT',
        policy_version: '2026-12-21.v1',
        metadata: {
          authorization: 'Bearer SECRET_SHOULD_BE_REDACTED',
          confirmation_id: 'cfm_raw_secret_token',
          note: 'peanut detected',
        },
      });
      await sink.record({
        timestamp: new Date().toISOString(),
        trace_id: traceId,
        user_id: null,
        operation: 'add_to_cart',
        entity_type: 'dish',
        entity_id: 'D0002',
        policy_name: 'DIETARY_POLICY',
        decision: 'allow',
        reason_code: 'ALLOWED',
        policy_version: '2026-12-21.v1',
        metadata: {},
      });

      const rows = await pool.query(
        'SELECT decision, reason_code, metadata FROM public.policy_audit_events WHERE trace_id = $1 ORDER BY decision ASC',
        [traceId]
      );
      assert.equal(rows.rowCount, 2);
      const denyRow = rows.rows.find((r) => r.decision === 'deny');
      assert.equal(denyRow.reason_code, 'ALLERGEN_CONFLICT');
      const metaText = JSON.stringify(denyRow.metadata);
      assert.equal(metaText.includes('SECRET_SHOULD_BE_REDACTED'), false);
      assert.equal(metaText.includes('cfm_raw_secret_token'), false);

      // Idempotent eval_runs upsert (simulate --resume)
      await upsertEvalRunPg(pool, {
        id: evalId,
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        total_cases: 1,
        passed_cases: 1,
        constraint_violations: 0,
        avg_tool_calls: 1,
        avg_latency_ms: 500,
        summary: { run_id: evalId, stage: 'first' },
      });
      await upsertEvalRunPg(pool, {
        id: evalId,
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        total_cases: 2,
        passed_cases: 2,
        constraint_violations: 0,
        avg_tool_calls: 1.5,
        avg_latency_ms: 600,
        summary: { run_id: evalId, stage: 'resumed' },
      });
      const evalRows = await pool.query('SELECT total_cases, summary FROM public.eval_runs WHERE id = $1', [evalId]);
      assert.equal(evalRows.rowCount, 1);
      assert.equal(evalRows.rows[0].total_cases, 2);
      assert.equal(evalRows.rows[0].summary.stage, 'resumed');
    } finally {
      await pool.query('DELETE FROM public.policy_audit_events WHERE trace_id = $1', [traceId]).catch(() => {});
      await pool.query('DELETE FROM public.eval_runs WHERE id = $1', [evalId]).catch(() => {});
      await pool.end();
    }

    // Verify failure handling never throws or crashes commerce flow
    let capturedErr: unknown = null;
    const brokenSink = new PostgresPolicyAuditSink('postgresql://invalid:invalid@127.0.0.1:1/none', {
      onError: (err) => {
        capturedErr = err;
      },
    });
    await brokenSink.record({
      timestamp: new Date().toISOString(),
      trace_id: 'broken-trace',
      user_id: null,
      operation: 'add_to_cart',
      entity_type: 'dish',
      entity_id: 'D1',
      policy_name: 'ALLERGEN_POLICY',
      decision: 'deny',
      reason_code: 'ALLERGEN_CONFLICT',
      policy_version: '2026-12-21.v1',
      metadata: {},
    });
    await brokenSink.close();
    assert.ok(capturedErr, 'Expected persistence failure to be routed to onError callback');
  });
});
