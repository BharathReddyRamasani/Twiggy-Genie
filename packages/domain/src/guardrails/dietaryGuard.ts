import type { Diet, DietEnforcementMode, DishVegType } from '@twiggy/contracts';
import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';

const VALID_VEG_TYPES = new Set<string>(['veg', 'egg', 'nonveg']);

export function normalizeVegType(value: string | null | undefined): DishVegType | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return VALID_VEG_TYPES.has(trimmed) ? (trimmed as DishVegType) : null;
}

/**
 * Mandatory Per-Item Dietary Compatibility Matrix (never inferred from dish name/description).
 * Missing, null, empty, or unknown veg_type fails closed across ALL diet modes.
 * - enforcementMode === 'strict' (default):
 *   - veg: veg_type === 'veg' strictly (egg, nonveg, unknown rejected).
 *   - jain: veg_type === 'veg' AND jain_friendly === true strictly.
 *   - eggetarian: veg_type in ('veg', 'egg').
 *   - nonveg: known veg, egg, nonveg all permitted (supports mixed carts natively).
 * - enforcementMode === 'preference':
 *   - Treats userDiet as a soft preference so mixed veg/egg/nonveg carts are permitted,
 *     while STILL requiring known valid veg_type metadata. Allergen checks stay strict.
 */
export function evaluateDietaryPolicy(
  userDiet: Diet,
  dish: { id: string; veg_type: DishVegType | string | null | undefined; jain_friendly: boolean | null | undefined },
  now: Date,
  enforcementMode: DietEnforcementMode = 'strict'
): PolicyDecision {
  const normalized = normalizeVegType(dish.veg_type);

  const deny = (reason: string) =>
    denyDecision({
      policy: 'DIETARY_POLICY',
      code: 'DIETARY_RESTRICTION_VIOLATION',
      reason,
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
      metadata: {
        user_diet: userDiet,
        diet_enforcement_mode: enforcementMode,
        dish_veg_type: dish.veg_type ?? null,
        jain_friendly: dish.jain_friendly ?? null,
      },
    });

  // Fail closed for missing, null, empty, or unknown veg_type across ALL modes
  if (!normalized) {
    return deny('Dietary classification is missing or invalid; excluded conservatively.');
  }

  if (enforcementMode === 'preference') {
    return allowDecision({
      policy: 'DIETARY_POLICY',
      entityType: 'dish',
      entityId: dish.id,
      now,
      reason: 'Permitted under dietary preference mode (mixed cart allowed; allergens remain strict).',
    });
  }

  switch (userDiet) {
    case 'nonveg':
      return allowDecision({ policy: 'DIETARY_POLICY', entityType: 'dish', entityId: dish.id, now });

    case 'veg':
      if (normalized === 'veg') {
        return allowDecision({ policy: 'DIETARY_POLICY', entityType: 'dish', entityId: dish.id, now });
      }
      if (normalized === 'egg') return deny('Contains egg; excluded under your vegetarian preference.');
      return deny('Non-vegetarian dish; excluded under your vegetarian preference.');

    case 'jain':
      if (normalized === 'veg' && dish.jain_friendly === true) {
        return allowDecision({ policy: 'DIETARY_POLICY', entityType: 'dish', entityId: dish.id, now });
      }
      if (normalized !== 'veg') return deny('Not vegetarian; excluded under your Jain preference.');
      if (dish.jain_friendly === null || dish.jain_friendly === undefined) {
        return deny('Jain-friendly metadata is missing; cannot verify Jain compatibility.');
      }
      return deny('Not explicitly marked Jain-friendly.');

    case 'eggetarian':
      if (normalized === 'veg' || normalized === 'egg') {
        return allowDecision({ policy: 'DIETARY_POLICY', entityType: 'dish', entityId: dish.id, now });
      }
      return deny('Non-vegetarian meat/seafood dish; excluded under your eggetarian preference.');
  }
}
