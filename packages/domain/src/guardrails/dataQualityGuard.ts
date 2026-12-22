import type { Dish } from '@twiggy/contracts';
import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';

const VALID_VEG_TYPES = new Set(['veg', 'egg', 'nonveg']);

export function evaluateDishDataQuality(
  dish: Pick<Dish, 'id' | 'veg_type' | 'jain_friendly' | 'allergens' | 'price_paise'>,
  hasDeclaredAllergens: boolean,
  now: Date
): PolicyDecision {
  if (!Number.isInteger(dish.price_paise) || dish.price_paise <= 0) {
    return denyDecision({
      policy: 'DATA_QUALITY_POLICY',
      code: 'PRICE_CHANGED',
      reason: 'Dish pricing metadata is missing or invalid.',
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
    });
  }

  if (dish.veg_type !== null && dish.veg_type !== undefined && !VALID_VEG_TYPES.has(dish.veg_type)) {
    return denyDecision({
      policy: 'DATA_QUALITY_POLICY',
      code: 'DIETARY_RESTRICTION_VIOLATION',
      reason: 'Dish dietary classification value is unrecognized.',
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
    });
  }

  if (hasDeclaredAllergens && !Array.isArray(dish.allergens)) {
    return denyDecision({
      policy: 'DATA_QUALITY_POLICY',
      code: 'ALLERGEN_DATA_UNKNOWN',
      reason: 'Allergen metadata is unavailable for this dish; excluded conservatively for safety.',
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
    });
  }

  return allowDecision({
    policy: 'DATA_QUALITY_POLICY',
    entityType: 'dish',
    entityId: dish.id,
    now,
  });
}
