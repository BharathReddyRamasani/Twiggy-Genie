import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Dish, Profile, Restaurant } from '@twiggy/contracts';
import {
  calculateEta,
  checkDietCompatibility,
  createFixedClock,
  evaluateDishSafety,
  GuardrailPolicyEngine,
  createPolicyContext,
} from '@twiggy/domain';

const NOW = new Date('2026-12-22T14:00:00Z'); // 19:30 IST

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    full_name: 'Test User',
    city: 'Hyderabad',
    delivery_address: 'Hyderabad Test',
    delivery_lat: null,
    delivery_lng: null,
    diet: 'nonveg',
    diet_enforcement_mode: 'strict',
    allergens: [],
    default_budget_paise: null,
    ...overrides,
  };
}

function makeDish(overrides: Partial<Dish> = {}): Dish {
  return {
    id: 'D9001',
    source_id: 'D9001',
    data_source: 'challenge_dataset',
    restaurant_id: 'R004',
    name: 'Test Dish',
    description: null,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 2,
    allergens: [],
    price_paise: 25000,
    prep_minutes: 15,
    rating: 4.2,
    is_available: true,
    ...overrides,
  };
}

describe('Mixed Dietary Cart Support & Extensible Provenance', () => {
  it('allows veg + nonveg + egg items in the same cart for nonveg user', () => {
    const engine = new GuardrailPolicyEngine();
    const ctx = createPolicyContext({
      operation: 'add_to_cart',
      userId: '11111111-1111-1111-1111-111111111111',
      profile: makeProfile({ diet: 'nonveg', diet_enforcement_mode: 'strict' }),
      clock: createFixedClock(NOW),
    });

    assert.equal(engine.evaluateDishSafety(ctx, makeDish({ id: 'D0079', veg_type: 'veg' })).allowed, true);
    assert.equal(engine.evaluateDishSafety(ctx, makeDish({ id: 'D0091', veg_type: 'nonveg' })).allowed, true);
    assert.equal(engine.evaluateDishSafety(ctx, makeDish({ id: 'D0097', veg_type: 'egg' })).allowed, true);
  });

  it('strict veg profile blocks nonveg, egg, and missing classification', () => {
    const strictVeg = makeProfile({ diet: 'veg', diet_enforcement_mode: 'strict' });
    assert.equal(evaluateDishSafety(strictVeg, makeDish({ veg_type: 'veg' })).eligible, true);
    assert.equal(evaluateDishSafety(strictVeg, makeDish({ veg_type: 'nonveg' })).eligible, false);
    assert.equal(evaluateDishSafety(strictVeg, makeDish({ veg_type: 'egg' })).eligible, false);
    assert.equal(evaluateDishSafety(strictVeg, makeDish({ veg_type: null })).eligible, false);
  });

  it('preference-mode veg profile permits mixed veg+nonveg with advisory warning while keeping allergens STRICT', () => {
    const prefVeg = makeProfile({
      diet: 'veg',
      diet_enforcement_mode: 'preference',
      allergens: ['peanut'],
    });

    const vegOk = evaluateDishSafety(prefVeg, makeDish({ veg_type: 'veg', allergens: [] }));
    assert.equal(vegOk.eligible, true);
    assert.equal(vegOk.diet_warning, undefined);

    const chickenOk = evaluateDishSafety(prefVeg, makeDish({ veg_type: 'nonveg', allergens: [] }));
    assert.equal(chickenOk.eligible, true);
    assert.match(chickenOk.diet_warning ?? '', /preference mode/i);

    // Allergen conflict MUST still be blocked even in preference mode!
    const peanutConflict = evaluateDishSafety(prefVeg, makeDish({ veg_type: 'nonveg', allergens: ['peanut'] }));
    assert.equal(peanutConflict.eligible, false);
    assert.equal(peanutConflict.allergen_ok, false);

    // Missing allergen metadata MUST still fail closed even in preference mode!
    const unknownAllergens = evaluateDishSafety(prefVeg, makeDish({ veg_type: 'veg', allergens: null }));
    assert.equal(unknownAllergens.eligible, false);
    assert.equal(unknownAllergens.allergen_metadata_status, 'unknown');

    // Missing veg_type MUST still fail closed for data quality!
    const unknownDiet = evaluateDishSafety(prefVeg, makeDish({ veg_type: null, allergens: [] }));
    assert.equal(unknownDiet.eligible, false);
  });

  it('strict Jain profile never treats vegetarian or missing jain_friendly metadata as Jain-compatible', () => {
    assert.equal(checkDietCompatibility('jain', 'veg', true, 'strict').ok, true);
    assert.equal(checkDietCompatibility('jain', 'veg', false, 'strict').ok, false);
    assert.equal(checkDietCompatibility('jain', 'veg', null, 'strict').ok, false);
    assert.equal(checkDietCompatibility('jain', 'nonveg', true, 'strict').ok, false);
  });

  it('handles extensible external restaurant provenance with explicit null rating and coords safely', () => {
    const extRestaurant: Restaurant = {
      id: 'EXT-R001',
      source_id: 'R001', // same source_id as challenge dataset R001, scoped under data_source='external'
      data_source: 'external',
      name: 'External Family Kitchen',
      description: 'Verified manual partner entry',
      city: 'Hyderabad',
      cuisine: 'Biryani',
      lat: null,
      lng: null,
      rating: null,
      open_hours: '10:00-23:00',
      is_open: true,
      price_band: null,
    };

    const eta = calculateEta(18, { lat: extRestaurant.lat, lng: extRestaurant.lng }, makeProfile());
    assert.equal(eta.eta_is_approximate, true);
    assert.ok(eta.eta_minutes > 18);
  });
});
