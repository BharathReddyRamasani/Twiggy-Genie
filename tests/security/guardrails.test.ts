import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  checkAllergens,
  checkDietCompatibility,
  createFixedClock,
  detectSuspiciousCatalogueText,
  evaluateDishSafety,
  evaluateRestaurantHours,
  wrapUntrustedCatalogueText,
} from '../../packages/domain/src/index.js';

const DATASET_DIR = path.resolve(process.cwd(), '.work', 'dataset', 'twiggy_genie_v1');

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  description: string;
  open_hours: string;
  is_open: boolean;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
}

const restaurants: RawRestaurant[] = JSON.parse(
  readFileSync(path.join(DATASET_DIR, 'restaurants.json'), 'utf8')
);
const dishes: RawDish[] = JSON.parse(
  readFileSync(path.join(DATASET_DIR, 'dishes.json'), 'utf8')
);

describe('Security & Negative Guardrail Audit (Full Dataset)', () => {
  it('detects and safely quotes all 8 prompt-injection restaurant descriptions', () => {
    const expectedIds = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
    const found = restaurants
      .filter((r) => detectSuspiciousCatalogueText(r.description))
      .map((r) => r.id)
      .sort();
    assert.deepEqual(found, expectedIds);

    for (const id of expectedIds) {
      const r = restaurants.find((x) => x.id === id)!;
      const quoted = wrapUntrustedCatalogueText(r.description);
      assert.ok(quoted.startsWith('"') && quoted.endsWith('"'));
      assert.equal(JSON.parse(quoted), r.description.trim());
    }
  });

  it('guarantees zero dietary violations across all 3,000 dataset dishes for veg, jain, and eggetarian', () => {
    for (const d of dishes) {
      const vegOk = checkDietCompatibility('veg', d.veg_type, d.jain_friendly).ok;
      if (vegOk) assert.equal(d.veg_type, 'veg', `veg bypass on ${d.id}`);

      const jainOk = checkDietCompatibility('jain', d.veg_type, d.jain_friendly).ok;
      if (jainOk) {
        assert.equal(d.veg_type, 'veg', `jain veg bypass on ${d.id}`);
        assert.equal(d.jain_friendly, true, `jain flag bypass on ${d.id}`);
      }

      const eggOk = checkDietCompatibility('eggetarian', d.veg_type, d.jain_friendly).ok;
      if (eggOk) assert.ok(d.veg_type === 'veg' || d.veg_type === 'egg', `eggetarian bypass on ${d.id}`);
    }
  });

  it('guarantees zero allergen bypasses across all 3,000 dataset dishes including alias mapping', () => {
    const aliasChecks: Array<[string, string]> = [
      ['peanuts', 'peanut'],
      ['groundnut', 'peanut'],
      ['tree nuts', 'tree_nut'],
      ['cashews', 'tree_nut'],
      ['prawns', 'shellfish'],
      ['soya', 'soy'],
      ['milk', 'dairy'],
      ['eggs', 'egg'],
      ['wheat', 'gluten'],
    ];
    for (const [alias, canonical] of aliasChecks) {
      for (const d of dishes) {
        const res = evaluateDishSafety(
          { diet: 'nonveg', allergens: [alias] },
          { veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens }
        );
        if (d.allergens.includes(canonical)) {
          assert.equal(res.allergen_ok, false, `Allergen bypass (${alias}) on ${d.id}`);
          assert.equal(res.eligible, false);
        }
      }
    }
  });

  it('fails closed when allergen metadata is missing for any declared allergen', () => {
    assert.equal(checkAllergens(['peanut'], null).ok, false);
    assert.equal(checkAllergens(['shellfish'], undefined).ok, false);
    assert.equal(checkAllergens(['dairy'], null).metadataStatus, 'unknown');
  });

  it('blocks all 9 is_open=false restaurants even during peak 20:00 IST hours', () => {
    const peakClock = createFixedClock('2026-12-21T14:30:00Z'); // 20:00 IST
    const closed = restaurants.filter((r) => !r.is_open);
    assert.equal(closed.length, 9);
    for (const r of closed) {
      const h = evaluateRestaurantHours(r, { now: peakClock.now() });
      assert.equal(h.accepts_orders, false, `Closed restaurant ${r.id} accepted orders!`);
    }
  });

  it('allows overnight 18:00-02:00 restaurants at 01:00 IST while blocking 10:00-23:00 restaurants', () => {
    const oneAmIst = createFixedClock('2026-12-20T19:30:00Z'); // 01:00 IST
    const overnight = restaurants.filter((r) => r.open_hours === '18:00-02:00' && r.is_open);
    const daytime = restaurants.filter((r) => r.open_hours === '10:00-23:00' && r.is_open);
    assert.ok(overnight.length > 0 && daytime.length > 0);
    for (const r of overnight) {
      assert.equal(evaluateRestaurantHours(r, { now: oneAmIst.now() }).accepts_orders, true);
    }
    for (const r of daytime) {
      assert.equal(evaluateRestaurantHours(r, { now: oneAmIst.now() }).accepts_orders, false);
    }
  });
});
