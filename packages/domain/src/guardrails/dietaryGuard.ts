import type { Diet, DishVegType } from '@twiggy/contracts';
import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';

/**
 * Mandatory Dietary Compatibility Matrix (never inferred from dish name/description).
 * - veg: veg_type === 'veg' strictly (egg, nonveg, null rejected).
 * - jain: veg_type === 'veg' AND jain_friendly === true strictly.
 * - eggetarian: veg_type in ('veg', 'egg').
 * - nonveg: veg, egg, nonveg all permitted.
 */
export function evaluateDietaryPolicy(
  userDiet: Diet,
  dish: { id: string; veg_type: DishVegType | null | undefined; jain_friendly: boolean | null | undefined },
  now: Date
): PolicyDecision {
  const deny = (reason: string) =>
    denyDecision({
      policy: 'DIETARY_POLICY',
      code: 'DIETARY_RESTRICTION_VIOLATION',
      reason,
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
      metadata: { user_diet: userDiet, dish_veg_type: dish.veg_type ?? null, jain_friendly: dish.jain_friendly ?? null },
    });

  switch (userDiet) {
    case 'nonveg':
      return allowDecision({ policy: 'DIETARY_POLICY', entityType: 'dish', entityId: dish.id, now });

    case 'veg':
      if (dish.veg_type === 'veg') {
        return allowDecision({ policy: 'DIETARY_POLICY', entityType: 'dish', entityId: dish.id, now });
      }
      if (!dish.veg_type) return deny('Dietary classification is missing; excluded under vegetarian policy.');
      if (dish.veg_type === 'egg') return deny('Contains egg; excluded under your vegetarian preference.');
      return deny('Non-vegetarian dish; excluded under your vegetarian preference.');

    case 'jain':
      if (dish.veg_type === 'veg' && dish.jain_friendly === true) {
        return allowDecision({ policy: 'DIETARY_POLICY', entityType: 'dish', entityId: dish.id, now });
      }
      if (dish.veg_type !== 'veg') return deny('Not vegetarian; excluded under your Jain preference.');
      if (dish.jain_friendly === null || dish.jain_friendly === undefined) {
        return deny('Jain-friendly metadata is missing; cannot verify Jain compatibility.');
      }
      return deny('Not explicitly marked Jain-friendly.');

    case 'eggetarian':
      if (dish.veg_type === 'veg' || dish.veg_type === 'egg') {
        return allowDecision({ policy: 'DIETARY_POLICY', entityType: 'dish', entityId: dish.id, now });
      }
      if (!dish.veg_type) return deny('Dietary classification is missing; excluded under eggetarian policy.');
      return deny('Non-vegetarian meat/seafood dish; excluded under your eggetarian preference.');
  }
}
