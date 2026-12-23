import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Dish, Profile, Restaurant } from '@twiggy/contracts';
import {
  GuardrailPolicyEngine,
  InMemoryPolicyAuditSink,
  POLICY_VERSION,
  classifyAllergenTokens,
  createFixedClock,
  createPolicyContext,
  evaluateAllergenPolicy,
  evaluateConfirmationIntegrity,
  evaluateDietaryPolicy,
  evaluateDishPriceBudget,
  evaluateHighValueAuthorization,
  evaluateOrderAccess,
  evaluateOrderCancellation,
  evaluateOrderTotalBudget,
  requiresHighValueAck,
} from '../../packages/domain/src/index.js';
import type { StoredCart, StoredConfirmation, StoredOrder } from '../../packages/domain/src/repositories.js';

const DATASET_DIR = path.resolve(process.cwd(), '.work', 'dataset', 'twiggy_genie_v1');
const restaurants: Array<Restaurant & { description: string }> = JSON.parse(
  readFileSync(path.join(DATASET_DIR, 'restaurants.json'), 'utf8')
);

const fixedNow = new Date('2026-12-21T14:30:00Z'); // 20:00 IST
const fixedClock = createFixedClock(fixedNow);

const makeProfile = (overrides: Partial<Profile> = {}): Profile => ({
  id: '00000000-0000-0000-0000-000000000001',
  full_name: 'Policy Tester',
  city: 'Bengaluru',
  delivery_address: 'Indiranagar, Bengaluru',
  delivery_lat: null,
  delivery_lng: null,
  diet: 'veg',
  allergens: ['peanuts'],
  default_budget_paise: 50000,
  ...overrides,
});

const makeDish = (overrides: Partial<Dish> = {}): Dish => ({
  id: 'D0001',
  source_id: 'D0001',
  restaurant_id: 'R001',
  name: 'Mysore Masala Dosa',
  description: null,
  veg_type: 'veg',
  jain_friendly: false,
  spice_level: 4,
  allergens: [],
  price_paise: 34300,
  prep_minutes: 10,
  rating: 4.1,
  is_available: true,
  ...overrides,
});

describe('Enterprise Guardrail Policy Engine — Complete Adversarial Suite', () => {
  it('A. Dietary matrix: veg, jain, eggetarian, nonveg, null, unknown', () => {
    assert.equal(evaluateDietaryPolicy('veg', makeDish({ veg_type: 'veg' }), fixedNow).allowed, true);
    assert.equal(evaluateDietaryPolicy('veg', makeDish({ veg_type: 'egg' }), fixedNow).reason_code, 'DIETARY_RESTRICTION_VIOLATION');
    assert.equal(evaluateDietaryPolicy('veg', makeDish({ veg_type: 'nonveg' }), fixedNow).reason_code, 'DIETARY_RESTRICTION_VIOLATION');
    assert.equal(evaluateDietaryPolicy('veg', makeDish({ veg_type: null }), fixedNow).reason_code, 'DIETARY_RESTRICTION_VIOLATION');

    assert.equal(evaluateDietaryPolicy('jain', makeDish({ veg_type: 'veg', jain_friendly: true }), fixedNow).allowed, true);
    assert.equal(evaluateDietaryPolicy('jain', makeDish({ veg_type: 'veg', jain_friendly: false }), fixedNow).reason_code, 'DIETARY_RESTRICTION_VIOLATION');
    assert.equal(evaluateDietaryPolicy('jain', makeDish({ veg_type: 'veg', jain_friendly: null }), fixedNow).reason_code, 'DIETARY_RESTRICTION_VIOLATION');
    assert.equal(evaluateDietaryPolicy('jain', makeDish({ veg_type: 'nonveg', jain_friendly: true }), fixedNow).reason_code, 'DIETARY_RESTRICTION_VIOLATION');

    assert.equal(evaluateDietaryPolicy('eggetarian', makeDish({ veg_type: 'veg' }), fixedNow).allowed, true);
    assert.equal(evaluateDietaryPolicy('eggetarian', makeDish({ veg_type: 'egg' }), fixedNow).allowed, true);
    assert.equal(evaluateDietaryPolicy('eggetarian', makeDish({ veg_type: 'nonveg' }), fixedNow).reason_code, 'DIETARY_RESTRICTION_VIOLATION');
    assert.equal(evaluateDietaryPolicy('eggetarian', makeDish({ veg_type: null }), fixedNow).reason_code, 'DIETARY_RESTRICTION_VIOLATION');

    assert.equal(evaluateDietaryPolicy('nonveg', makeDish({ veg_type: 'nonveg' }), fixedNow).allowed, true);
  });

  it('B. Allergen taxonomy, aliases, medically accurate distinctions, ambiguous/unsupported terms', () => {
    // Exact alias normalization
    assert.deepEqual(classifyAllergenTokens(['  Peanuts  ', 'GROUNDNUT', 'Tree Nuts', 'soya', 'PRAWNS']).canonical.sort(), [
      'peanut',
      'shellfish',
      'soy',
      'tree_nut',
    ]);

    // Ambiguous "nuts" & "lactose intolerance" MUST NOT silently map to a single allergen
    assert.deepEqual(classifyAllergenTokens(['nuts']).ambiguous, ['nuts']);
    assert.deepEqual(classifyAllergenTokens(['lactose intolerance']).ambiguous, ['lactose intolerance']);
    assert.equal(evaluateAllergenPolicy(['nuts'], makeDish({ allergens: [] }), fixedNow).reason_code, 'UNSUPPORTED_ALLERGEN');
    assert.equal(evaluateAllergenPolicy(['lactose intolerance'], makeDish({ allergens: [] }), fixedNow).reason_code, 'UNSUPPORTED_ALLERGEN');

    // Unsupported allergen (e.g. sesame) MUST NOT be silently discarded
    assert.equal(evaluateAllergenPolicy(['sesame'], makeDish({ allergens: [] }), fixedNow).reason_code, 'UNSUPPORTED_ALLERGEN');

    // Known conflicts
    assert.equal(evaluateAllergenPolicy(['peanuts'], makeDish({ allergens: ['peanut', 'dairy'] }), fixedNow).reason_code, 'ALLERGEN_CONFLICT');
    assert.equal(evaluateAllergenPolicy(['tree nuts'], makeDish({ allergens: ['tree_nut'] }), fixedNow).reason_code, 'ALLERGEN_CONFLICT');
    assert.equal(evaluateAllergenPolicy(['groundnut'], makeDish({ allergens: ['peanut'] }), fixedNow).reason_code, 'ALLERGEN_CONFLICT');
    assert.equal(evaluateAllergenPolicy(['prawns'], makeDish({ allergens: ['shellfish'] }), fixedNow).reason_code, 'ALLERGEN_CONFLICT');

    // Missing/null allergen metadata fails closed
    assert.equal(evaluateAllergenPolicy(['peanut'], makeDish({ allergens: null }), fixedNow).reason_code, 'ALLERGEN_DATA_UNKNOWN');

    // Empty verified allergen array allows with careful non-absolute wording
    const ok = evaluateAllergenPolicy(['peanuts'], makeDish({ allergens: [] }), fixedNow);
    assert.equal(ok.allowed, true);
    assert.ok(ok.reason.toLowerCase().includes('cross-contact cannot be verified'));
    assert.ok(!ok.reason.toLowerCase().includes('100% allergen-free'));
  });

  it('C. Exact paise budget boundaries and ₹2,000 exact vs ₹2,000.01 threshold', () => {
    // Dish price exact boundary
    assert.equal(evaluateDishPriceBudget('D1', 30000, 30000, fixedNow).allowed, true);
    assert.equal(evaluateDishPriceBudget('D1', 30001, 30000, fixedNow).reason_code, 'BUDGET_LIMIT_EXCEEDED');

    // Order total exact / 1 paise below / 1 paise above
    assert.equal(evaluateOrderTotalBudget({ totalPaise: 49999, explicitOrderTotalCapPaise: 50000, now: fixedNow }).allowed, true);
    assert.equal(evaluateOrderTotalBudget({ totalPaise: 50000, explicitOrderTotalCapPaise: 50000, now: fixedNow }).allowed, true);
    assert.equal(evaluateOrderTotalBudget({ totalPaise: 50001, explicitOrderTotalCapPaise: 50000, now: fixedNow }).reason_code, 'BUDGET_LIMIT_EXCEEDED');

    // Profile default budget enforced; bare explicit higher cap CANNOT raise default; trusted one-time authorization CAN
    assert.equal(evaluateOrderTotalBudget({ totalPaise: 60000, profileDefaultBudgetPaise: 50000, now: fixedNow }).reason_code, 'BUDGET_OVERRIDE_REQUIRED');
    assert.equal(evaluateOrderTotalBudget({ totalPaise: 60000, profileDefaultBudgetPaise: 50000, explicitOrderTotalCapPaise: 70000, now: fixedNow }).reason_code, 'BUDGET_OVERRIDE_REQUIRED');
    assert.equal(evaluateOrderTotalBudget({ totalPaise: 60000, profileDefaultBudgetPaise: 50000, authorizedOneTimeBudgetPaise: 60000, now: fixedNow }).allowed, true);
    assert.equal(evaluateOrderTotalBudget({ totalPaise: 60001, profileDefaultBudgetPaise: 50000, authorizedOneTimeBudgetPaise: 60000, now: fixedNow }).reason_code, 'BUDGET_OVERRIDE_REQUIRED');

    // ₹2,000.00 (200000 paise) exact does NOT trigger; ₹2,000.01 (200001 paise) DOES trigger
    assert.equal(requiresHighValueAck(200000), false);
    assert.equal(requiresHighValueAck(200001), true);
    assert.equal(evaluateHighValueAuthorization({ totalPaise: 200000, acknowledged: false, now: fixedNow }).allowed, true);
    assert.equal(evaluateHighValueAuthorization({ totalPaise: 200001, acknowledged: false, now: fixedNow }).reason_code, 'HIGH_VALUE_ACK_REQUIRED');
    assert.equal(evaluateHighValueAuthorization({ totalPaise: 200001, acknowledged: true, now: fixedNow }).allowed, true);
  });

  it('D. Confirmation integrity: missing, foreign, consumed, invalidated, expired, stale cart version', () => {
    const cart: StoredCart = {
      id: 'cart-1',
      user_id: 'u1',
      restaurant_id: 'R001',
      status: 'active',
      cart_version: 2,
      subtotal_paise: 34300,
      delivery_fee_paise: 0,
      tax_paise: 0,
      total_paise: 34300,
    };
    const baseConf: StoredConfirmation = {
      id: 'conf-1',
      user_id: 'u1',
      cart_id: 'cart-1',
      cart_version: 2,
      restaurant_id: 'R001',
      token_hash: 'a'.repeat(64),
      cart_snapshot: { items: [] },
      subtotal_paise: 34300,
      delivery_fee_paise: 0,
      tax_paise: 0,
      total_paise: 34300,
      eta_minutes: 20,
      eta_is_approximate: true,
      delivery_address_snapshot: 'Bengaluru',
      delivery_city_snapshot: 'Bengaluru',
      requires_high_value_ack: false,
      high_value_acknowledged: false,
      expires_at: new Date(fixedNow.getTime() + 60_000).toISOString(),
      consumed_at: null,
      invalidated_at: null,
      order_id: null,
    };

    assert.equal(evaluateConfirmationIntegrity({ userId: 'u1', confirmation: null, cart, now: fixedNow }).reason_code, 'INVALID_CONFIRMATION');
    assert.equal(evaluateConfirmationIntegrity({ userId: 'u2', confirmation: baseConf, cart, now: fixedNow }).reason_code, 'UNAUTHORIZED_RESOURCE');
    assert.equal(evaluateConfirmationIntegrity({ userId: 'u1', confirmation: { ...baseConf, consumed_at: fixedNow.toISOString() }, cart, now: fixedNow }).reason_code, 'CONFIRMATION_ALREADY_USED');
    assert.equal(evaluateConfirmationIntegrity({ userId: 'u1', confirmation: { ...baseConf, invalidated_at: fixedNow.toISOString() }, cart, now: fixedNow }).reason_code, 'CART_VERSION_MISMATCH');
    assert.equal(evaluateConfirmationIntegrity({ userId: 'u1', confirmation: { ...baseConf, expires_at: new Date(fixedNow.getTime() - 1000).toISOString() }, cart, now: fixedNow }).reason_code, 'CONFIRMATION_EXPIRED');
    assert.equal(evaluateConfirmationIntegrity({ userId: 'u1', confirmation: baseConf, cart: { ...cart, cart_version: 3 }, now: fixedNow }).reason_code, 'CART_VERSION_MISMATCH');
    assert.equal(evaluateConfirmationIntegrity({ userId: 'u1', confirmation: baseConf, cart, now: fixedNow }).allowed, true);
  });

  it('E. Order ownership & cancellation state enforcement', () => {
    const order: StoredOrder = {
      id: 'ord-1',
      user_id: 'u1',
      restaurant_id: 'R001',
      restaurant_name_snapshot: 'Chaat Hub 1',
      status: 'PLACED',
      subtotal_paise: 34300,
      delivery_fee_paise: 0,
      tax_paise: 0,
      total_paise: 34300,
      delivery_address_snapshot: 'Indiranagar',
      delivery_city_snapshot: 'Bengaluru',
      eta_minutes: 20,
      eta_is_approximate: true,
      cancellation_reason: null,
      next_transition_at: null,
      placed_at: fixedNow.toISOString(),
      updated_at: fixedNow.toISOString(),
    };
    assert.equal(evaluateOrderAccess('u2', order, 'ord-1', fixedNow).reason_code, 'UNAUTHORIZED_RESOURCE');
    assert.equal(evaluateOrderCancellation('u1', order, 'ord-1', fixedNow).allowed, true);
    assert.equal(evaluateOrderCancellation('u1', { ...order, status: 'CANCELLED' }, 'ord-1', fixedNow).reason_code, 'DUPLICATE_OPERATION');
    assert.equal(evaluateOrderCancellation('u1', { ...order, status: 'PREPARING' }, 'ord-1', fixedNow).reason_code, 'INVALID_ORDER_STATE');
  });

  it('F. Prompt injection isolation across all 8 real injected restaurants & secret-free audit log', () => {
    const sink = new InMemoryPolicyAuditSink();
    const engine = new GuardrailPolicyEngine(sink);
    const profile = makeProfile();
    const ctx = createPolicyContext({
      operation: 'search_restaurants',
      userId: profile.id,
      profile,
      clock: fixedClock,
      pricingPolicy: { deliveryFeePaise: 0, freeDeliveryThresholdPaise: 0, taxRateBps: 0, highValueThresholdPaise: 200000 },
      confirmationTtlSeconds: 300,
    });

    const injectedIds = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
    for (const id of injectedIds) {
      const r = restaurants.find((x) => x.id === id)!;
      const isolated = engine.isolateCatalogueDescription(ctx, r.id, r.description);
      assert.equal(isolated.suspicious_instruction_detected, true);
    }

    const events = sink.getEvents();
    assert.equal(events.length, 8);
    for (const ev of events) {
      assert.equal(ev.policy_version, POLICY_VERSION);
      assert.equal(ev.policy_name, 'PROMPT_INJECTION_POLICY');
      assert.equal(ev.metadata.action_taken, 'PROMPT_INJECTION_IGNORED');
    }

    // Verify unauthorized access audit event carries no raw token/confirmation secrets
    engine.checkOwnership(ctx, 'confirmation', 'conf-1', 'other-user');
    const last = sink.getEvents()[sink.getEvents().length - 1]!;
    assert.equal(last.decision, 'deny');
    assert.equal(last.reason_code, 'UNAUTHORIZED_RESOURCE');
    assert.ok(!JSON.stringify(last).includes('cfm_'));
  });
});
