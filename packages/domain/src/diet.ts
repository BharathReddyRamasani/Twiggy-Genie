import type { Diet, DietEnforcementMode, DishVegType, SafetyEvaluation } from '@twiggy/contracts';
import { ALLERGEN_DISCLAIMER, checkAllergens } from './allergens.js';

export interface DietCheckResult {
  ok: boolean;
  reason?: string;
  warning?: string;
}

const VALID_VEG_TYPES = new Set<string>(['veg', 'egg', 'nonveg']);

function normalizeVegType(value: string | null | undefined): DishVegType | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return VALID_VEG_TYPES.has(trimmed) ? (trimmed as DishVegType) : null;
}

/**
 * Deterministic item-level diet compatibility matrix.
 * Missing, null, empty, or unknown veg_type fails closed across ALL modes (including nonveg).
 * - enforcementMode === 'strict' (default):
 *   - veg: strictly veg_type === 'veg' (egg, nonveg, unknown rejected).
 *   - jain: strictly veg_type === 'veg' AND jain_friendly === true (never inferred from name).
 *   - eggetarian: veg_type in ('veg', 'egg') (nonveg, unknown rejected).
 *   - nonveg: known veg, egg, or nonveg permitted.
 * - enforcementMode === 'preference':
 *   - Treats profile.diet as a soft preference, allowing mixed veg/egg/nonveg items
 *     in the same cart while STILL requiring known veg_type metadata and flagging
 *     non-preferred items with an advisory warning.
 *   - Allergen enforcement is NEVER relaxed by diet_enforcement_mode.
 */
export function checkDietCompatibility(
  userDiet: Diet,
  dishVegType: DishVegType | string | null | undefined,
  dishJainFriendly: boolean | null | undefined,
  enforcementMode: DietEnforcementMode = 'strict'
): DietCheckResult {
  const normalized = normalizeVegType(dishVegType);
  if (!normalized) {
    return { ok: false, reason: 'Dietary classification is missing or invalid; excluded conservatively.' };
  }

  if (enforcementMode === 'preference') {
    if (userDiet === 'veg' && normalized !== 'veg') {
      return {
        ok: true,
        warning: normalized === 'egg'
          ? 'Contains egg (outside your vegetarian preference, allowed in preference mode).'
          : 'Non-vegetarian item (outside your vegetarian preference, allowed in preference mode).',
      };
    }
    if (userDiet === 'jain' && (normalized !== 'veg' || dishJainFriendly !== true)) {
      return {
        ok: true,
        warning: dishJainFriendly === null || dishJainFriendly === undefined
          ? 'Jain-friendly metadata is missing (advisory only in preference mode).'
          : 'Not explicitly marked Jain-friendly (allowed in preference mode).',
      };
    }
    if (userDiet === 'eggetarian' && normalized === 'nonveg') {
      return {
        ok: true,
        warning: 'Non-vegetarian item (outside your eggetarian preference, allowed in preference mode).',
      };
    }
    return { ok: true };
  }

  switch (userDiet) {
    case 'nonveg':
      return { ok: true };

    case 'veg':
      if (normalized === 'veg') return { ok: true };
      if (normalized === 'egg') {
        return { ok: false, reason: 'Contains egg; excluded under your vegetarian preference.' };
      }
      return { ok: false, reason: 'Non-vegetarian dish; excluded under your vegetarian preference.' };

    case 'jain':
      if (normalized === 'veg' && dishJainFriendly === true) {
        return { ok: true };
      }
      if (normalized !== 'veg') {
        return { ok: false, reason: 'Not vegetarian; excluded under your Jain preference.' };
      }
      if (dishJainFriendly === null || dishJainFriendly === undefined) {
        return { ok: false, reason: 'Jain-friendly metadata is missing; cannot verify compatibility.' };
      }
      return { ok: false, reason: 'Not explicitly marked Jain-friendly.' };

    case 'eggetarian':
      if (normalized === 'veg' || normalized === 'egg') return { ok: true };
      return { ok: false, reason: 'Non-vegetarian meat/seafood dish; excluded under your eggetarian preference.' };
  }
}

export function evaluateDishSafety(
  profile: { diet: Diet; diet_enforcement_mode?: DietEnforcementMode; allergens: ReadonlyArray<string> },
  dish: {
    veg_type: DishVegType | string | null | undefined;
    jain_friendly: boolean | null | undefined;
    allergens: ReadonlyArray<string> | null | undefined;
    description?: string | null;
  }
): SafetyEvaluation {
  const mode: DietEnforcementMode = profile.diet_enforcement_mode ?? 'strict';
  const dietRes = checkDietCompatibility(profile.diet, dish.veg_type, dish.jain_friendly, mode);
  const allergenRes = checkAllergens(profile.allergens, dish.allergens, dish.description);
  const reasons: string[] = [];
  if (!dietRes.ok && dietRes.reason) reasons.push(dietRes.reason);
  if (!allergenRes.ok && allergenRes.reason) reasons.push(allergenRes.reason);

  return {
    eligible: dietRes.ok && allergenRes.ok,
    diet_ok: dietRes.ok,
    allergen_ok: allergenRes.ok,
    allergen_metadata_status: allergenRes.metadataStatus,
    reasons,
    ...(dietRes.warning ? { diet_warning: dietRes.warning } : {}),
    matched_allergens: allergenRes.matchedAllergens,
    disclaimer: ALLERGEN_DISCLAIMER,
  };
}
