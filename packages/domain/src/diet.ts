import type { Diet, DishVegType, SafetyEvaluation } from '@twiggy/contracts';
import { ALLERGEN_DISCLAIMER, checkAllergens } from './allergens.js';

export interface DietCheckResult {
  ok: boolean;
  reason?: string;
}

/**
 * Deterministic diet compatibility matrix.
 * - veg: strictly veg_type === 'veg' (egg and nonveg rejected; unknown rejected).
 * - jain: strictly veg_type === 'veg' AND jain_friendly === true (never inferred from name).
 * - eggetarian: veg_type in ('veg', 'egg') (nonveg and unknown rejected).
 * - nonveg: any diet class allowed.
 */
export function checkDietCompatibility(
  userDiet: Diet,
  dishVegType: DishVegType | null | undefined,
  dishJainFriendly: boolean | null | undefined
): DietCheckResult {
  switch (userDiet) {
    case 'nonveg':
      return { ok: true };

    case 'veg':
      if (dishVegType === 'veg') return { ok: true };
      if (!dishVegType) {
        return { ok: false, reason: 'Dietary classification is missing; excluded for vegetarian safety.' };
      }
      if (dishVegType === 'egg') {
        return { ok: false, reason: 'Contains egg; excluded under your vegetarian preference.' };
      }
      return { ok: false, reason: 'Non-vegetarian dish; excluded under your vegetarian preference.' };

    case 'jain':
      if (dishVegType === 'veg' && dishJainFriendly === true) {
        return { ok: true };
      }
      if (dishVegType !== 'veg') {
        return { ok: false, reason: 'Not vegetarian; excluded under your Jain preference.' };
      }
      if (dishJainFriendly === null || dishJainFriendly === undefined) {
        return { ok: false, reason: 'Jain-friendly metadata is missing; cannot verify compatibility.' };
      }
      return { ok: false, reason: 'Not explicitly marked Jain-friendly.' };

    case 'eggetarian':
      if (dishVegType === 'veg' || dishVegType === 'egg') return { ok: true };
      if (!dishVegType) {
        return { ok: false, reason: 'Dietary classification is missing; excluded for eggetarian safety.' };
      }
      return { ok: false, reason: 'Non-vegetarian meat/seafood dish; excluded under your eggetarian preference.' };
  }
}

export function evaluateDishSafety(
  profile: { diet: Diet; allergens: ReadonlyArray<string> },
  dish: {
    veg_type: DishVegType | null | undefined;
    jain_friendly: boolean | null | undefined;
    allergens: ReadonlyArray<string> | null | undefined;
  }
): SafetyEvaluation {
  const dietRes = checkDietCompatibility(profile.diet, dish.veg_type, dish.jain_friendly);
  const allergenRes = checkAllergens(profile.allergens, dish.allergens);
  const reasons: string[] = [];
  if (!dietRes.ok && dietRes.reason) reasons.push(dietRes.reason);
  if (!allergenRes.ok && allergenRes.reason) reasons.push(allergenRes.reason);

  return {
    eligible: dietRes.ok && allergenRes.ok,
    diet_ok: dietRes.ok,
    allergen_ok: allergenRes.ok,
    allergen_metadata_status: allergenRes.metadataStatus,
    reasons,
    matched_allergens: allergenRes.matchedAllergens,
    disclaimer: ALLERGEN_DISCLAIMER,
  };
}
