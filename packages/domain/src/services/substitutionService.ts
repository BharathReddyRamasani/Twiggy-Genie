import type { Dish, DishSummary, Profile, Restaurant, UserPreference } from '@twiggy/contracts';
import { SYSTEM_CLOCK, type Clock } from '../clock.js';
import { calculateEta, DEFAULT_ETA_POLICY, type EtaPolicy } from '../eta.js';
import { evaluateDishSafety } from '../diet.js';
import { evaluateRestaurantHours } from '../hours.js';
import { DEFAULT_CONFIRMATION_TTL_SECONDS } from '../confirmation.js';
import { GuardrailPolicyEngine, createPolicyContext } from '../guardrails/index.js';
import { DEFAULT_PRICING_POLICY, formatInrFromPaise, paiseToRupees } from '../money.js';

export interface SubstitutionCandidate {
  dish: Dish;
  restaurant: Restaurant;
}

export interface SubstitutionRequest {
  /** Dish being replaced or avoided (excluded from results). */
  sourceDish?: Pick<Dish, 'id' | 'name' | 'price_paise' | 'spice_level' | 'veg_type' | 'restaurant_id'> | null;
  /** Cuisine of the source restaurant when known. */
  sourceCuisine?: string | null;
  /** Explicit preference signals (e.g. "less spicy", "cheaper", "paneer"). */
  targetMaxSpiceLevel?: number;
  targetMinSpiceLevel?: number;
  queryKeywords?: string[];
  maxPricePaise?: number;
  maxEtaMinutes?: number;
  limit?: number;
  /** Saved user preferences (cuisines, disliked ingredients, etc.). */
  preferences?: ReadonlyArray<UserPreference>;
  /** Restrict candidates to same restaurant (useful for single-restaurant cart swaps). */
  sameRestaurantOnly?: boolean;
}

export interface RankedSubstitution {
  dish: DishSummary;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  score: number;
  reasons: string[];
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3);
}

function tokenOverlapRatio(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) {
    if (tb.has(t)) shared += 1;
  }
  return shared / Math.max(1, Math.min(ta.size, tb.size));
}

function extractDislikedTerms(preferences: ReadonlyArray<UserPreference> = []): string[] {
  const terms: string[] = [];
  for (const p of preferences) {
    if (!p.is_active) continue;
    if (p.preference_key === 'disliked_ingredients' || p.preference_key === 'food_exclusions') {
      if (Array.isArray(p.preference_value)) {
        for (const v of p.preference_value) terms.push(String(v).toLowerCase());
      } else if (typeof p.preference_value === 'string') {
        terms.push(p.preference_value.toLowerCase());
      }
    }
  }
  return terms;
}

function extractPreferredCuisines(preferences: ReadonlyArray<UserPreference> = []): string[] {
  const out: string[] = [];
  for (const p of preferences) {
    if (!p.is_active) continue;
    if (p.preference_key === 'preferred_cuisine' || p.preference_key === 'preferred_cuisines') {
      if (Array.isArray(p.preference_value)) {
        for (const v of p.preference_value) out.push(String(v).toLowerCase());
      } else if (typeof p.preference_value === 'string') {
        out.push(p.preference_value.toLowerCase());
      }
    }
  }
  return out;
}

/**
 * Deterministic, explainable dish substitution ranker.
 * - Filters ALL candidates through GuardrailPolicyEngine (diet, allergen, availability,
 *   restaurant hours, missing metadata) before scoring.
 * - Never ranks an unsafe or unavailable dish as a valid alternative.
 * - Produces identical ordering for identical inputs via stable tie-breaking.
 */
export function rankSafeSubstitutions(
  profile: Profile,
  candidates: ReadonlyArray<SubstitutionCandidate>,
  req: SubstitutionRequest = {},
  options: {
    policyEngine?: GuardrailPolicyEngine;
    clock?: Clock;
    etaPolicy?: EtaPolicy;
  } = {}
): RankedSubstitution[] {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const now = clock.now();
  const etaPolicy = options.etaPolicy ?? DEFAULT_ETA_POLICY;
  const policyEngine = options.policyEngine ?? new GuardrailPolicyEngine();
  const ctx = createPolicyContext({
    operation: 'rank_substitutions',
    userId: profile.id,
    profile,
    clock,
    pricingPolicy: DEFAULT_PRICING_POLICY,
    confirmationTtlSeconds: DEFAULT_CONFIRMATION_TTL_SECONDS,
  });

  const limit = Math.max(1, Math.min(20, req.limit ?? 5));
  const disliked = extractDislikedTerms(req.preferences);
  const preferredCuisines = extractPreferredCuisines(req.preferences);
  const keywords = (req.queryKeywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);

  const ranked: RankedSubstitution[] = [];

  for (const { dish, restaurant } of candidates) {
    // Exclude the dish being replaced
    if (req.sourceDish && dish.id === req.sourceDish.id) continue;

    // Optional same-restaurant constraint for seamless cart swap
    if (req.sameRestaurantOnly && req.sourceDish && dish.restaurant_id !== req.sourceDish.restaurant_id) {
      continue;
    }

    // Strict dish & restaurant availability
    if (!dish.is_available) continue;
    const hours = evaluateRestaurantHours(restaurant, { now });
    if (!hours.accepts_orders) continue;

    // Strict GuardrailPolicyEngine safety gate (diet + allergen + missing metadata)
    const safetyDecision = policyEngine.evaluateDishSafety(ctx, dish);
    if (!safetyDecision.allowed) continue;

    // Explicit user budget cap
    if (req.maxPricePaise !== undefined && dish.price_paise > req.maxPricePaise) continue;

    // Explicit spice bounds
    if (req.targetMaxSpiceLevel !== undefined) {
      if (dish.spice_level === null || dish.spice_level > req.targetMaxSpiceLevel) continue;
    }
    if (req.targetMinSpiceLevel !== undefined) {
      if (dish.spice_level === null || dish.spice_level < req.targetMinSpiceLevel) continue;
    }

    const eta = calculateEta(
      dish.prep_minutes,
      { lat: restaurant.lat, lng: restaurant.lng },
      profile,
      etaPolicy,
      restaurant.city
    );
    if (eta.cross_city) continue;
    if (req.maxEtaMinutes !== undefined && eta.eta_minutes > req.maxEtaMinutes) continue;

    // Soft disliked ingredient filter (avoid recommending if user explicitly dislikes it)
    const dishTextLower = `${dish.name} ${dish.description ?? ''}`.toLowerCase();
    if (disliked.some((term) => term.length >= 3 && dishTextLower.includes(term))) {
      continue;
    }

    // Explainable weighted deterministic score
    let score = 0;
    const reasons: string[] = [];

    if (req.sourceCuisine && restaurant.cuisine.toLowerCase() === req.sourceCuisine.toLowerCase()) {
      score += 20;
      reasons.push(`Same cuisine (${restaurant.cuisine})`);
    } else if (preferredCuisines.some((c) => restaurant.cuisine.toLowerCase().includes(c))) {
      score += 12;
      reasons.push(`Matches preferred cuisine (${restaurant.cuisine})`);
    }

    if (req.sourceDish) {
      if (dish.restaurant_id === req.sourceDish.restaurant_id) {
        score += 25;
        reasons.push('Same restaurant (no cart switch needed)');
      }
      const overlap = tokenOverlapRatio(dish.name, req.sourceDish.name);
      if (overlap > 0) {
        score += Math.round(overlap * 20);
        reasons.push('Similar dish style');
      }
      const priceDiffRatio = Math.abs(dish.price_paise - req.sourceDish.price_paise) / Math.max(1, req.sourceDish.price_paise);
      if (priceDiffRatio <= 0.15) {
        score += 15;
        reasons.push('Similar price');
      } else if (priceDiffRatio <= 0.3) {
        score += 8;
      }
      if (
        req.targetMaxSpiceLevel !== undefined &&
        req.sourceDish.spice_level !== null &&
        dish.spice_level !== null &&
        dish.spice_level < req.sourceDish.spice_level
      ) {
        score += 15;
        reasons.push(`Milder spice (${dish.spice_level}/5 vs ${req.sourceDish.spice_level}/5)`);
      }
    }

    if (keywords.length > 0) {
      const hitCount = keywords.filter((kw) => dishTextLower.includes(kw)).length;
      if (hitCount > 0) {
        score += hitCount * 15;
        reasons.push('Matches requested keyword');
      }
    }

    if (typeof dish.rating === 'number' && dish.rating >= 4) {
      score += Math.round(dish.rating * 3);
      reasons.push(`Rated ${dish.rating.toFixed(1)}`);
    } else if (typeof restaurant.rating === 'number' && restaurant.rating >= 4) {
      score += Math.round(restaurant.rating * 2);
    }

    if (eta.eta_minutes <= 30) {
      score += 10;
      reasons.push(`Fast ETA (${eta.label})`);
    } else if (eta.eta_minutes <= 45) {
      score += 5;
    }

    // Preserve dietary & allergen safety reason clearly
    const evalSafety = evaluateDishSafety(profile, dish);
    if (profile.diet === 'jain') reasons.push('Jain-friendly');
    else if (profile.diet === 'veg') reasons.push('Vegetarian');
    if (profile.allergens.length > 0 && evalSafety.allergen_metadata_status === 'verified_present') {
      reasons.push(`No listed ${profile.allergens.join(', ')}`);
    }

    const summary: DishSummary = {
      id: dish.id,
      restaurant_id: dish.restaurant_id,
      name: dish.name,
      price_paise: dish.price_paise,
      price_rupees: paiseToRupees(dish.price_paise),
      price_formatted: formatInrFromPaise(dish.price_paise),
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
      prep_minutes: dish.prep_minutes,
      rating: dish.rating,
      is_available: dish.is_available,
      eta,
      safety: evalSafety,
      match_reasons: reasons,
    };

    ranked.push({
      dish: summary,
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
      cuisine: restaurant.cuisine,
      score,
      reasons,
    });
  }

  // Deterministic ordering with stable tie-breakers
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.dish.eta.eta_minutes !== b.dish.eta.eta_minutes) {
      return a.dish.eta.eta_minutes - b.dish.eta.eta_minutes;
    }
    if (a.dish.price_paise !== b.dish.price_paise) {
      return a.dish.price_paise - b.dish.price_paise;
    }
    return a.dish.id.localeCompare(b.dish.id);
  });

  return ranked.slice(0, limit);
}
