import { createHash } from 'node:crypto';
import type {
  ActiveBudgetAuthorizationView,
  AddToCartInput,
  BudgetAuthorizationChallenge,
  BudgetWarning,
  CancelOrderInput,
  CartGroupView,
  CartItemView,
  CartView,
  Dish,
  DishSummary,
  GetMenuInput,
  OrderGroupView,
  OrderItemView,
  OrderPreviewGroup,
  OrderPreviewResult,
  OrderView,
  PreviewOrderInput,
  PlaceOrderInput,
  Profile,
  Restaurant,
  RestaurantSearchResult,
  SavedCartSummary,
  SearchRestaurantsInput,
  TrackOrderInput,
  UpdateProfileInput,
} from '@twiggy/contracts';
import { ALLERGEN_DISCLAIMER, normalizeAllergenList } from '../allergens.js';
import { SYSTEM_CLOCK, type Clock } from '../clock.js';
import {
  DEFAULT_CONFIRMATION_TTL_SECONDS,
  computeBasketFingerprint,
  computeExpiryIso,
  generateBudgetChallengeToken,
  generateConfirmationToken,
  hashConfirmationToken,
} from '../confirmation.js';
import { evaluateDishSafety } from '../diet.js';
import { DomainError } from '../errors.js';
import { DEFAULT_ETA_POLICY, calculateEta, type EtaPolicy } from '../eta.js';
import {
  GuardrailPolicyEngine,
  PolicyError,
  createPolicyContext,
  evaluateOrderTotalBudget,
  type PolicyAuditSink,
} from '../guardrails/index.js';
import { sanitizeCatalogueDescriptionForModel } from '../security.js';
import { evaluateRestaurantHours } from '../hours.js';
import { computeOrderGroupStatus, isOrderCancellable } from '../lifecycle.js';
import {
  DEFAULT_PRICING_POLICY,
  computeOrderTotals,
  formatInrFromPaise,
  paiseToRupees,
  rupeesToPaise,
  type PricingPolicy,
} from '../money.js';
import type {
  AuthContext,
  CheckoutConfirmationCartRef,
  CommerceRepository,
  StoredOrder,
  StoredOrderGroup,
  StoredOrderItem,
} from '../repositories.js';

export interface CommerceServiceConfig {
  pricingPolicy: PricingPolicy;
  etaPolicy: EtaPolicy;
  confirmationTtlSeconds: number;
  simulatorIntervalSeconds: number;
  clock: Clock;
}

export interface AvailabilityHint {
  reason: 'not_in_city' | 'filtered_out_in_city';
  message: string;
  city_unfiltered_matching_dishes: number;
  city_diet_allergen_eligible_dishes: number;
  available_in_other_cities: Array<{
    city: string;
    matching_dishes: number;
    eligible_dishes: number;
  }>;
  name_only_restaurants: Array<{
    id: string;
    name: string;
    cuisine: string;
    note: string;
  }>;
}

function scoreQueryMatch(text: string, query: string): number {
  const hay = text.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  if (hay === needle) return 120;
  if (hay.includes(needle)) return 100;
  const tokens = needle.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return 0;
  let score = 0;
  for (const t of tokens) {
    if (hay.includes(t)) score += 35;
  }
  return score;
}

export const DEFAULT_COMMERCE_CONFIG: CommerceServiceConfig = {
  pricingPolicy: DEFAULT_PRICING_POLICY,
  etaPolicy: DEFAULT_ETA_POLICY,
  confirmationTtlSeconds: DEFAULT_CONFIRMATION_TTL_SECONDS,
  simulatorIntervalSeconds: 30,
  clock: SYSTEM_CLOCK,
};

function buildDishSummary(
  dish: Dish,
  restaurant: Restaurant,
  profile: Profile,
  config: CommerceServiceConfig
): DishSummary {
  const safety = evaluateDishSafety(profile, dish);
  const eta = calculateEta(
    dish.prep_minutes,
    { lat: restaurant.lat, lng: restaurant.lng },
    profile,
    config.etaPolicy,
    restaurant.city
  );

  const matchReasons: string[] = [];
  if (safety.eligible) {
    if (profile.diet === 'jain') matchReasons.push('Marked Jain-friendly');
    else if (profile.diet === 'veg') matchReasons.push('Vegetarian');
    else if (profile.diet === 'eggetarian') matchReasons.push(dish.veg_type === 'egg' ? 'Eggetarian (egg)' : 'Vegetarian');
    if (profile.allergens.length > 0 && safety.allergen_metadata_status === 'verified_present') {
      matchReasons.push(`No listed ${profile.allergens.join(', ')}`);
    }
  }
  if (dish.spice_level !== null && dish.spice_level >= 3) {
    matchReasons.push(`Spice level ${dish.spice_level}/5`);
  }
  matchReasons.push(`ETA ${eta.label}`);

  return {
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
    safety,
    match_reasons: matchReasons,
  };
}

function buildOrderView(
  order: StoredOrder,
  items: StoredOrderItem[],
  history: OrderView['status_history']
): OrderView {
  const mappedItems: OrderItemView[] = items.map((it) => ({
    id: it.id,
    dish_id: it.dish_id,
    dish_name: it.dish_name_snapshot,
    quantity: it.quantity,
    unit_price_paise: it.unit_price_paise,
    unit_price_rupees: paiseToRupees(it.unit_price_paise),
    unit_price_formatted: formatInrFromPaise(it.unit_price_paise),
    line_total_paise: it.line_total_paise,
    line_total_rupees: paiseToRupees(it.line_total_paise),
    line_total_formatted: formatInrFromPaise(it.line_total_paise),
    notes: it.notes,
  }));

  return {
    id: order.id,
    order_group_id: order.order_group_id ?? null,
    restaurant_id: order.restaurant_id,
    restaurant_name: order.restaurant_name_snapshot,
    status: order.status,
    subtotal_paise: order.subtotal_paise,
    subtotal_rupees: paiseToRupees(order.subtotal_paise),
    subtotal_formatted: formatInrFromPaise(order.subtotal_paise),
    delivery_fee_paise: order.delivery_fee_paise,
    delivery_fee_rupees: paiseToRupees(order.delivery_fee_paise),
    delivery_fee_formatted: formatInrFromPaise(order.delivery_fee_paise),
    tax_paise: order.tax_paise,
    tax_rupees: paiseToRupees(order.tax_paise),
    tax_formatted: formatInrFromPaise(order.tax_paise),
    total_paise: order.total_paise,
    total_rupees: paiseToRupees(order.total_paise),
    total_formatted: formatInrFromPaise(order.total_paise),
    delivery_address: order.delivery_address_snapshot,
    delivery_city: order.delivery_city_snapshot,
    eta_minutes: order.eta_minutes,
    eta_is_approximate: order.eta_is_approximate,
    cancellable: isOrderCancellable(order.status),
    cancellation_reason: order.cancellation_reason,
    placed_at: order.placed_at,
    updated_at: order.updated_at,
    items: mappedItems,
    status_history: history,
  };
}

function buildOrderGroupView(group: StoredOrderGroup, orders: OrderView[]): OrderGroupView {
  const cancellableCount = orders.filter((o) => o.cancellable).length;
  const computedStatus = orders.length > 0 ? computeOrderGroupStatus(orders.map((o) => o.status)) : group.status;
  return {
    id: group.id,
    is_group: true,
    status: computedStatus,
    restaurant_count: group.restaurant_count,
    item_count: group.item_count,
    subtotal_paise: group.subtotal_paise,
    subtotal_rupees: paiseToRupees(group.subtotal_paise),
    subtotal_formatted: formatInrFromPaise(group.subtotal_paise),
    delivery_fee_paise: group.delivery_fee_paise,
    delivery_fee_rupees: paiseToRupees(group.delivery_fee_paise),
    delivery_fee_formatted: formatInrFromPaise(group.delivery_fee_paise),
    tax_paise: group.tax_paise,
    tax_rupees: paiseToRupees(group.tax_paise),
    tax_formatted: formatInrFromPaise(group.tax_paise),
    total_paise: group.total_paise,
    total_rupees: paiseToRupees(group.total_paise),
    total_formatted: formatInrFromPaise(group.total_paise),
    currency: group.currency ?? 'INR',
    delivery_address: group.delivery_address_snapshot,
    delivery_city: group.delivery_city_snapshot,
    cancellable: orders.length > 0 && cancellableCount === orders.length,
    partially_cancellable: cancellableCount > 0 && cancellableCount < orders.length,
    placed_at: group.placed_at,
    updated_at: group.updated_at,
    orders,
  };
}

function emptyCartView(config: CommerceServiceConfig): CartView {
  return {
    cart_id: null,
    cart_version: 0,
    basket_version: 'empty',
    restaurant_count: 0,
    groups: [],
    restaurant: null,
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
    eta: null,
    requires_high_value_ack: false,
    high_value_threshold_rupees: paiseToRupees(config.pricingPolicy.highValueThresholdPaise),
    safety_summary: {
      all_eligible: true,
      issues: [],
      disclaimer: ALLERGEN_DISCLAIMER,
    },
  };
}

function mapRpcErrorStatus(code: string): number {
  switch (code) {
    case 'CONFIRMATION_FORBIDDEN':
    case 'ORDER_FORBIDDEN':
      return 403;
    case 'CONFIRMATION_NOT_FOUND':
    case 'ORDER_NOT_FOUND':
      return 404;
    case 'CONFIRMATION_ALREADY_USED':
    case 'CONFIRMATION_INVALIDATED':
    case 'CONFIRMATION_EXPIRED':
    case 'CART_MODIFIED':
    case 'CART_SNAPSHOT_MISMATCH':
    case 'PRICE_CHANGED':
    case 'DISH_UNAVAILABLE':
    case 'RESTAURANT_CLOSED':
    case 'ORDER_ALREADY_CANCELLED':
    case 'CANCELLATION_NOT_ALLOWED':
    case 'ORDER_NOT_CANCELLABLE':
    case 'PARTIAL_CANCELLATION_CONFIRMATION_REQUIRED':
    case 'HIGH_VALUE_ACK_REQUIRED':
    case 'BUDGET_AUTHORIZATION_INVALID':
    case 'BUDGET_AUTHORIZATION_EXPIRED':
      return 409;
    case 'CROSS_CITY_DELIVERY_UNSUPPORTED':
    case 'DIET_VIOLATION':
    case 'ALLERGEN_CONFLICT':
    case 'ALLERGEN_METADATA_UNKNOWN':
    case 'BUDGET_OVERRIDE_REQUIRED':
    case 'BUDGET_LIMIT_EXCEEDED':
      return 422;
    default:
      return 400;
  }
}

export class CommerceService {
  private readonly repo: CommerceRepository;
  private readonly config: CommerceServiceConfig;
  public readonly policyEngine: GuardrailPolicyEngine;

  constructor(
    repo: CommerceRepository,
    config: Partial<CommerceServiceConfig> = {},
    auditSink?: PolicyAuditSink
  ) {
    this.repo = repo;
    this.policyEngine = new GuardrailPolicyEngine(auditSink);
    this.config = {
      pricingPolicy: config.pricingPolicy ?? DEFAULT_COMMERCE_CONFIG.pricingPolicy,
      etaPolicy: config.etaPolicy ?? DEFAULT_COMMERCE_CONFIG.etaPolicy,
      confirmationTtlSeconds:
        config.confirmationTtlSeconds ?? DEFAULT_COMMERCE_CONFIG.confirmationTtlSeconds,
      simulatorIntervalSeconds:
        config.simulatorIntervalSeconds ?? DEFAULT_COMMERCE_CONFIG.simulatorIntervalSeconds,
      clock: config.clock ?? DEFAULT_COMMERCE_CONFIG.clock,
    };
  }

  private createCtx(auth: AuthContext, operation: string) {
    return createPolicyContext({
      operation,
      userId: auth.userId,
      profile: auth.profile,
      clock: this.config.clock,
      pricingPolicy: this.config.pricingPolicy,
      confirmationTtlSeconds: this.config.confirmationTtlSeconds,
    });
  }

  public getConfig(): CommerceServiceConfig {
    return this.config;
  }

  // ---------------------------------------------------------------------------
  // Profile
  // ---------------------------------------------------------------------------
  public async getProfile(auth: AuthContext): Promise<Profile> {
    const profile = await this.repo.getProfile(auth.userId);
    if (!profile) {
      throw new DomainError('PROFILE_NOT_FOUND', 'User profile not found.', 404);
    }
    return profile;
  }

  public async updateProfile(auth: AuthContext, input: UpdateProfileInput): Promise<Profile> {
    const current = await this.repo.getProfile(auth.userId);
    const budgetPaise =
      input.default_budget_paise !== undefined
        ? input.default_budget_paise
        : input.default_budget_rupees !== undefined
          ? input.default_budget_rupees === null
            ? null
            : rupeesToPaise(input.default_budget_rupees)
          : current?.default_budget_paise ?? null;

    const allergens =
      input.allergens !== undefined
        ? normalizeAllergenList(input.allergens)
        : current?.allergens ?? [];

    const updated = await this.repo.upsertProfile({
      id: auth.userId,
      full_name: input.full_name ?? current?.full_name ?? '',
      city: input.city ?? current?.city ?? 'Bengaluru',
      delivery_address: input.delivery_address ?? current?.delivery_address ?? '',
      delivery_lat: input.delivery_lat !== undefined ? input.delivery_lat : current?.delivery_lat ?? null,
      delivery_lng: input.delivery_lng !== undefined ? input.delivery_lng : current?.delivery_lng ?? null,
      diet: input.diet ?? current?.diet ?? 'veg',
      diet_enforcement_mode: input.diet_enforcement_mode ?? current?.diet_enforcement_mode ?? 'strict',
      allergens,
      default_budget_paise: budgetPaise,
      is_eval_user: current?.is_eval_user ?? false,
    });

    const policyChanged =
      !current ||
      current.default_budget_paise !== updated.default_budget_paise ||
      current.diet !== updated.diet ||
      current.diet_enforcement_mode !== updated.diet_enforcement_mode ||
      JSON.stringify(current.allergens) !== JSON.stringify(updated.allergens);
    if (policyChanged) {
      await this.repo.invalidateAllUserConfirmations?.(auth.userId);
    }
    return updated;
  }

  // ---------------------------------------------------------------------------
  // Tool 1: search_restaurants
  // ---------------------------------------------------------------------------
  public async searchRestaurants(
    auth: AuthContext,
    input: SearchRestaurantsInput
  ): Promise<{
    city: string;
    applied_filters: Record<string, unknown>;
    restaurants: RestaurantSearchResult[];
    total_matching_restaurants: number;
    availability_hint?: AvailabilityHint;
    disclaimer: string;
  }> {
    const profile = auth.profile;
    const city = input.city ?? profile.city;
    const maxPricePaise = input.max_price !== undefined ? rupeesToPaise(input.max_price) : undefined;

    // Interpret natural-language spice hint if caller didn't pass explicit min_spice_level
    let effectiveQuery = input.query?.trim() || undefined;
    let minSpiceLevel = input.min_spice_level;
    if (effectiveQuery && minSpiceLevel === undefined && /\bspicy\b/i.test(effectiveQuery)) {
      minSpiceLevel = 3;
      const stripped = effectiveQuery.replace(/\b(spicy|food|dish|dishes|something|order|please)\b/gi, '').trim();
      effectiveQuery = stripped.length > 0 ? stripped : undefined;
    }

    const candidates = await this.repo.listRestaurants({
      city,
      cuisine: input.cuisine,
      minRating: input.min_rating,
      includeClosed: input.include_closed ?? true,
      limit: 120,
      offset: 0,
    });

    if (candidates.length === 0) {
      return {
        city,
        applied_filters: {
          diet: profile.diet,
          allergens: profile.allergens,
          cuisine: input.cuisine ?? null,
          max_price_rupees: input.max_price ?? null,
          max_delivery_eta_minutes: input.max_delivery_eta_minutes ?? null,
        },
        restaurants: [],
        total_matching_restaurants: 0,
        disclaimer: ALLERGEN_DISCLAIMER,
      };
    }

    const allDishes = await this.repo.listDishesByRestaurants({
      restaurantIds: candidates.map((r) => r.id),
      query: effectiveQuery,
      maxPricePaise,
      minSpiceLevel,
      maxSpiceLevel: input.max_spice_level,
      availableOnly: true,
    });

    const dishesByRestaurant = new Map<string, Dish[]>();
    for (const d of allDishes) {
      const list = dishesByRestaurant.get(d.restaurant_id);
      if (list) list.push(d);
      else dishesByRestaurant.set(d.restaurant_id, [d]);
    }

    const hasDishConstraint = Boolean(
      effectiveQuery ||
        maxPricePaise !== undefined ||
        minSpiceLevel !== undefined ||
        input.max_spice_level !== undefined
    );

    const ctx = this.createCtx(auth, 'search_restaurants');
    const results: RestaurantSearchResult[] = [];
    for (const r of candidates) {
      this.policyEngine.isolateCatalogueDescription(ctx, r.id, r.description);
      const hours = evaluateRestaurantHours(r, { now: this.config.clock.now() });
      if (!input.include_closed && !hours.accepts_orders) continue;

      const rDishes = dishesByRestaurant.get(r.id) ?? [];
      const matchingDishes: DishSummary[] = [];
      let excludedCount = 0;

      for (const d of rDishes) {
        const summary = buildDishSummary(d, r, profile, this.config);
        if (!summary.safety.eligible) {
          excludedCount += 1;
          continue;
        }
        if (
          input.max_delivery_eta_minutes !== undefined &&
          summary.eta.eta_minutes > input.max_delivery_eta_minutes
        ) {
          excludedCount += 1;
          continue;
        }
        matchingDishes.push(summary);
      }

      if (matchingDishes.length === 0 && (hasDishConstraint || input.max_delivery_eta_minutes !== undefined)) {
        continue;
      }

      // Rank matching dishes: query relevance desc, rating desc, price asc
      matchingDishes.sort((a, b) => {
        if (effectiveQuery) {
          const sa = scoreQueryMatch(a.name, effectiveQuery);
          const sb = scoreQueryMatch(b.name, effectiveQuery);
          if (sb !== sa) return sb - sa;
        }
        return (b.rating ?? 0) - (a.rating ?? 0) || a.price_paise - b.price_paise;
      });

      const minPrep = matchingDishes.length > 0
        ? Math.min(...matchingDishes.map((d) => d.prep_minutes))
        : 15;
      const restaurantEta = calculateEta(
        minPrep,
        { lat: r.lat, lng: r.lng },
        profile,
        this.config.etaPolicy,
        r.city
      );

      if (
        input.max_delivery_eta_minutes !== undefined &&
        restaurantEta.eta_minutes > input.max_delivery_eta_minutes
      ) {
        continue;
      }

      // Only include restaurants that have at least one eligible dish when profile has restrictions
      if (matchingDishes.length === 0 && (profile.diet !== 'nonveg' || profile.allergens.length > 0)) {
        continue;
      }

      results.push({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description_untrusted: sanitizeCatalogueDescriptionForModel(r.description),
        rating: r.rating,
        data_source: r.data_source,
        price_band: r.price_band,
        hours,
        eta: restaurantEta,
        matching_dishes: matchingDishes.slice(0, 5),
        excluded_count: excludedCount,
      });
    }

    // Sort: query relevance desc, open restaurants first, rating desc (unverified null last), ETA asc
    results.sort((a, b) => {
      if (effectiveQuery || input.cuisine) {
        const q = effectiveQuery ?? input.cuisine ?? '';
        const scoreA =
          Math.max(
            scoreQueryMatch(a.cuisine, q),
            scoreQueryMatch(a.name, q) * 0.5,
            ...a.matching_dishes.map((d) => scoreQueryMatch(d.name, q))
          );
        const scoreB =
          Math.max(
            scoreQueryMatch(b.cuisine, q),
            scoreQueryMatch(b.name, q) * 0.5,
            ...b.matching_dishes.map((d) => scoreQueryMatch(d.name, q))
          );
        if (scoreB !== scoreA) return scoreB - scoreA;
      }
      if (a.hours.accepts_orders !== b.hours.accepts_orders) {
        return a.hours.accepts_orders ? -1 : 1;
      }
      const ra = a.rating ?? -1;
      const rb = b.rating ?? -1;
      if (rb !== ra) return rb - ra;
      return a.eta.eta_minutes - b.eta.eta_minutes;
    });

    const offset = input.offset ?? 0;
    const limit = input.limit ?? 10;

    // When a specific query or cuisine yields 0 matches, provide an exact DB-grounded diagnostic hint
    // so callers/AI never fabricate alternatives or burn extra searches on unrelated kitchens.
    let availabilityHint: AvailabilityHint | undefined;
    const searchTerm = effectiveQuery ?? input.cuisine;
    if (results.length === 0 && searchTerm) {
      const needle = searchTerm.toLowerCase();
      const unfilteredCityDishes = await this.repo.listDishesByRestaurants({
        restaurantIds: candidates.map((r) => r.id),
        query: searchTerm,
        availableOnly: false,
      });
      const cityDietEligible = unfilteredCityDishes.filter((d) =>
        evaluateDishSafety(profile, d).eligible
      ).length;

      const nameOnlyRestaurants = candidates
        .filter(
          (r) =>
            r.name.toLowerCase().includes(needle) &&
            !r.cuisine.toLowerCase().includes(needle)
        )
        .slice(0, 3)
        .map((r) => ({
          id: r.id,
          name: r.name,
          cuisine: r.cuisine,
          note: `Name mentions "${searchTerm}" but cuisine is ${r.cuisine} with 0 matching "${searchTerm}" dishes on its menu.`,
        }));

      const allRestaurants = await this.repo.listRestaurants({
        includeClosed: true,
        limit: 200,
        offset: 0,
      });
      const otherRestaurants = allRestaurants.filter((r) => r.city !== city);
      const otherMatchingDishes = await this.repo.listDishesByRestaurants({
        restaurantIds: otherRestaurants.map((r) => r.id),
        query: searchTerm,
        availableOnly: true,
      });
      const cityById = new Map(otherRestaurants.map((r) => [r.id, r.city]));
      const otherStats = new Map<string, { matching: number; eligible: number }>();
      for (const d of otherMatchingDishes) {
        const c = cityById.get(d.restaurant_id);
        if (!c) continue;
        const entry = otherStats.get(c) ?? { matching: 0, eligible: 0 };
        entry.matching += 1;
        if (evaluateDishSafety(profile, d).eligible) entry.eligible += 1;
        otherStats.set(c, entry);
      }
      const availableInOtherCities = Array.from(otherStats.entries())
        .map(([c, st]) => ({
          city: c,
          matching_dishes: st.matching,
          eligible_dishes: st.eligible,
        }))
        .sort((a, b) => b.eligible_dishes - a.eligible_dishes || b.matching_dishes - a.matching_dishes);

      const reason =
        unfilteredCityDishes.length > 0 ? 'filtered_out_in_city' : 'not_in_city';
      const otherCitiesText =
        availableInOtherCities.length > 0
          ? ` Available in: ${availableInOtherCities.map((c) => `${c.city} (${c.eligible_dishes} eligible / ${c.matching_dishes} total)`).join(', ')}.`
          : '';
      const message =
        reason === 'filtered_out_in_city'
          ? `${unfilteredCityDishes.length} "${searchTerm}" dish(es) exist in ${city} (${cityDietEligible} match your diet/allergens), but 0 passed all active filters (price, ETA, spice, or open hours).${otherCitiesText}`
          : `No "${searchTerm}" dishes exist in the ${city} catalogue right now.${otherCitiesText}`;

      availabilityHint = {
        reason,
        message,
        city_unfiltered_matching_dishes: unfilteredCityDishes.length,
        city_diet_allergen_eligible_dishes: cityDietEligible,
        available_in_other_cities: availableInOtherCities,
        name_only_restaurants: nameOnlyRestaurants,
      };
    }

    return {
      city,
      applied_filters: {
        diet: profile.diet,
        allergens: profile.allergens,
        cuisine: input.cuisine ?? null,
        query: input.query ?? null,
        max_price_rupees: input.max_price ?? null,
        min_rating: input.min_rating ?? null,
        max_delivery_eta_minutes: input.max_delivery_eta_minutes ?? null,
        min_spice_level: minSpiceLevel ?? null,
      },
      restaurants: results.slice(offset, offset + limit),
      total_matching_restaurants: results.length,
      ...(availabilityHint ? { availability_hint: availabilityHint } : {}),
      disclaimer: ALLERGEN_DISCLAIMER,
    };
  }

  // ---------------------------------------------------------------------------
  // Tool 2: get_menu
  // ---------------------------------------------------------------------------
  public async getMenu(
    auth: AuthContext,
    input: GetMenuInput
  ): Promise<{
    restaurant: {
      id: string;
      name: string;
      city: string;
      cuisine: string;
      description_untrusted: string;
      rating: number | null;
      data_source?: Restaurant['data_source'];
      hours: ReturnType<typeof evaluateRestaurantHours>;
      eta: ReturnType<typeof calculateEta>;
    };
    items: DishSummary[];
    excluded_count: number;
    disclaimer: string;
  }> {
    const restaurant = await this.repo.getRestaurantById(input.restaurant_id);
    if (!restaurant) {
      throw new DomainError(
        'RESTAURANT_NOT_FOUND',
        `Restaurant "${input.restaurant_id}" was not found.`,
        404
      );
    }

    const ctx = this.createCtx(auth, 'get_menu');
    this.policyEngine.isolateCatalogueDescription(ctx, restaurant.id, restaurant.description);
    const hours = evaluateRestaurantHours(restaurant, { now: this.config.clock.now() });
    const rawDishes = await this.repo.listDishesByRestaurants({
      restaurantIds: [restaurant.id],
      query: input.query,
      availableOnly: false,
    });

    const allSummaries = rawDishes.map((d) =>
      buildDishSummary(d, restaurant, auth.profile, this.config)
    );
    const eligibleItems = allSummaries.filter((s) => s.safety.eligible);
    const excludedCount = allSummaries.length - eligibleItems.length;

    const chosen = input.include_ineligible ? allSummaries : eligibleItems;
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 50;

    const minPrep = chosen.length > 0 ? Math.min(...chosen.map((d) => d.prep_minutes)) : 15;
    const eta = calculateEta(
      minPrep,
      { lat: restaurant.lat, lng: restaurant.lng },
      auth.profile,
      this.config.etaPolicy,
      restaurant.city
    );

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        description_untrusted: sanitizeCatalogueDescriptionForModel(restaurant.description),
        rating: restaurant.rating,
        data_source: restaurant.data_source,
        hours,
        eta,
      },
      items: chosen.slice(offset, offset + limit),
      excluded_count: excludedCount,
      disclaimer: ALLERGEN_DISCLAIMER,
    };
  }

  public async getRestaurantDetail(
    auth: AuthContext,
    restaurantId: string
  ): Promise<Awaited<ReturnType<CommerceService['getMenu']>>> {
    return this.getMenu(auth, {
      restaurant_id: restaurantId,
      include_ineligible: true,
      limit: 100,
      offset: 0,
    });
  }

  // ---------------------------------------------------------------------------
  // Tool 3: add_to_cart (multi-restaurant basket: one active cart per restaurant)
  // ---------------------------------------------------------------------------
  public async addToCart(auth: AuthContext, input: AddToCartInput): Promise<CartView> {
    const liveProfile = await this.repo.getProfile(auth.userId);
    const effectiveAuth: AuthContext = liveProfile ? { ...auth, profile: liveProfile } : auth;
    const ctx = this.createCtx(effectiveAuth, 'add_to_cart');
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 50) {
      throw new DomainError('INVALID_QUANTITY', 'Quantity must be an integer between 1 and 50.', 400);
    }

    // Optional request idempotency (ADV-20): replay identical retry without mutating cart; reject reused key w/ different payload.
    const idemKey = input.idempotency_key?.trim() || undefined;
    const idemFingerprint = idemKey
      ? createHash('sha256')
          .update(
            JSON.stringify({
              dish_id: input.dish_id,
              quantity: input.quantity,
              notes: input.notes ?? null,
              replace_cart: Boolean(input.replace_cart),
              explicit_budget_rupees: input.explicit_budget_rupees ?? null,
            }),
            'utf8'
          )
          .digest('hex')
      : null;

    let reservedIdemKey = false;
    if (idemKey && idemFingerprint && this.repo.reserveCartIdempotencyKey) {
      const resv = await this.repo.reserveCartIdempotencyKey({
        userId: effectiveAuth.userId,
        operation: 'add_to_cart',
        idempotencyKey: idemKey,
        requestFingerprint: idemFingerprint,
      });
      if (!resv.acquired) {
        if (resv.existing.request_fingerprint !== idemFingerprint) {
          throw new DomainError(
            'IDEMPOTENCY_KEY_REUSED',
            'This idempotency_key was already used with a different add_to_cart payload.',
            409
          );
        }
        // Wait briefly if a simultaneous twin call is finishing its transaction
        let payload = resv.existing.response_payload as Record<string, unknown>;
        for (let i = 0; i < 15 && payload && payload.__pending === true; i++) {
          await new Promise((r) => setTimeout(r, 40));
          const latest = await this.repo.getCartIdempotencyRecord?.(effectiveAuth.userId, 'add_to_cart', idemKey);
          if (!latest) break;
          payload = latest.response_payload as Record<string, unknown>;
        }
        if (payload && payload.__pending === true) {
          throw new DomainError('DUPLICATE_OPERATION', 'An identical add_to_cart request is currently in progress.', 409);
        }
        return payload as unknown as CartView;
      }
      reservedIdemKey = true;
    } else if (idemKey && idemFingerprint && this.repo.getCartIdempotencyRecord) {
      const prior = await this.repo.getCartIdempotencyRecord(effectiveAuth.userId, 'add_to_cart', idemKey);
      if (prior) {
        if (prior.request_fingerprint !== idemFingerprint) {
          throw new DomainError(
            'IDEMPOTENCY_KEY_REUSED',
            'This idempotency_key was already used with a different add_to_cart payload.',
            409
          );
        }
        return prior.response_payload as CartView;
      }
    }

    try {

    // Always resolve dish & restaurant identity strictly from database (never trust LLM restaurant_id)
    const dish = await this.repo.getDishById(input.dish_id);
    if (!dish) {
      throw new DomainError('DISH_NOT_FOUND', `Dish "${input.dish_id}" was not found.`, 404);
    }

    const restaurant = await this.repo.getRestaurantById(dish.restaurant_id);
    if (!restaurant) {
      throw new DomainError('RESTAURANT_NOT_FOUND', 'Restaurant for dish was not found.', 404);
    }

    const existingForRest = this.repo.getActiveCartForRestaurant
      ? await this.repo.getActiveCartForRestaurant(effectiveAuth.userId, restaurant.id)
      : await this.repo.getActiveCart(effectiveAuth.userId);
    const sameRestCart = existingForRest?.restaurant_id === restaurant.id ? existingForRest : null;
    const existingItems = sameRestCart ? await this.repo.getCartItems(sameRestCart.id) : [];

    // Compute projected COMBINED total across ALL active restaurant carts for aggregate budget enforcement
    const allActiveCarts = this.repo.listActiveCarts
      ? await this.repo.listActiveCarts(effectiveAuth.userId)
      : sameRestCart
        ? [sameRestCart]
        : [];
    let otherCartsTotalPaise = 0;
    for (const c of allActiveCarts) {
      if (sameRestCart && c.id === sameRestCart.id) continue;
      otherCartsTotalPaise += c.total_paise;
    }

    const simulatedLines = existingItems
      .filter((it) => it.dish_id !== dish.id)
      .map((it) => ({ unitPricePaise: it.unit_price_paise, quantity: it.quantity }));
    const existingSame = existingItems.find((it) => it.dish_id === dish.id);
    const nextQty = (existingSame?.quantity ?? 0) + input.quantity;
    if (nextQty > 50) {
      throw new DomainError('INVALID_QUANTITY', 'Maximum quantity per dish is 50.', 400);
    }
    simulatedLines.push({ unitPricePaise: dish.price_paise, quantity: nextQty });
    const projectedRestTotals = computeOrderTotals(simulatedLines, this.config.pricingPolicy);
    const projectedAggregateTotalPaise = otherCartsTotalPaise + projectedRestTotals.totalPaise;

    // CENTRALIZED POLICY ENGINE GATE (availability, data quality, diet, allergens, aggregate budget)
    this.policyEngine.assertCanAddToCart(ctx, {
      restaurant,
      dish,
      cart: sameRestCart,
      hasExistingItems: existingItems.length > 0,
      currentRestaurantName: restaurant.name,
      replaceCart: true,
      projectedTotalPaise: projectedAggregateTotalPaise,
      explicitOrderTotalCapPaise:
        input.explicit_budget_rupees !== undefined
          ? rupeesToPaise(input.explicit_budget_rupees)
          : undefined,
    });

    const activeCart = sameRestCart ?? (await this.repo.createOrGetActiveCart(auth.userId, restaurant.id));

    await this.repo.upsertCartItem({
      cartId: activeCart.id,
      dishId: dish.id,
      quantity: nextQty,
      unitPricePaise: dish.price_paise,
      notes: input.notes ?? existingSame?.notes ?? null,
    });

    await this.repo.saveCartTotals(
      activeCart.id,
      {
        subtotal_paise: projectedRestTotals.subtotalPaise,
        delivery_fee_paise: projectedRestTotals.deliveryFeePaise,
        tax_paise: projectedRestTotals.taxPaise,
        total_paise: projectedRestTotals.totalPaise,
      },
      true
    );
    // Invalidate ALL pending confirmations & budget authorizations for this user (fixes cross-restaurant stale confirmation bypass!)
    if (this.repo.invalidateAllUserConfirmations) {
      await this.repo.invalidateAllUserConfirmations(effectiveAuth.userId);
    } else {
      await this.repo.invalidateCartConfirmations(activeCart.id);
    }

    const cartView = await this.viewCart(effectiveAuth);
    if (idemKey && idemFingerprint && this.repo.saveCartIdempotencyRecord) {
      const saved = await this.repo.saveCartIdempotencyRecord({
        userId: effectiveAuth.userId,
        operation: 'add_to_cart',
        idempotencyKey: idemKey,
        requestFingerprint: idemFingerprint,
        responsePayload: cartView,
      });
      if (!saved.inserted && saved.existing) {
        if (saved.existing.request_fingerprint !== idemFingerprint) {
          throw new DomainError(
            'IDEMPOTENCY_KEY_REUSED',
            'This idempotency_key was already used with a different add_to_cart payload.',
            409
          );
        }
        return saved.existing.response_payload as CartView;
      }
    }
    return cartView;
    } catch (err) {
      if (reservedIdemKey && idemKey && this.repo.releaseCartIdempotencyKey) {
        await this.repo.releaseCartIdempotencyKey(effectiveAuth.userId, 'add_to_cart', idemKey).catch(() => {});
      }
      throw err;
    }
  }

  public async clearRestaurantCart(auth: AuthContext, restaurantId: string): Promise<CartView> {
    if (this.repo.clearRestaurantCart) {
      await this.repo.clearRestaurantCart(auth.userId, restaurantId);
    } else {
      const existing = await this.repo.getActiveCart(auth.userId);
      if (existing && existing.restaurant_id === restaurantId) {
        await this.repo.clearCart(auth.userId);
      }
    }
    if (this.repo.invalidateAllUserConfirmations) {
      await this.repo.invalidateAllUserConfirmations(auth.userId);
    }
    return this.viewCart(auth);
  }

  public async listSavedCarts(auth: AuthContext): Promise<SavedCartSummary[]> {
    const saved = await this.repo.listSavedCarts(auth.userId);
    const out: SavedCartSummary[] = [];
    for (const entry of saved) {
      if (!entry.cart.restaurant_id) continue;
      const rest = await this.repo.getRestaurantById(entry.cart.restaurant_id);
      if (!rest) continue;
      const hours = evaluateRestaurantHours(rest, { now: this.config.clock.now() });
      out.push({
        cart_id: entry.cart.id,
        restaurant_id: rest.id,
        restaurant_name: rest.name,
        city: rest.city,
        cuisine: rest.cuisine,
        accepts_orders: hours.accepts_orders,
        item_count: entry.item_count,
        total_paise: entry.cart.total_paise,
        total_formatted: formatInrFromPaise(entry.cart.total_paise),
        cart_version: entry.cart.cart_version,
      });
    }
    return out;
  }

  public async switchCartRestaurant(auth: AuthContext, restaurantId: string): Promise<CartView> {
    const rest = await this.repo.getRestaurantById(restaurantId);
    if (!rest) {
      throw new DomainError('RESTAURANT_NOT_FOUND', `Restaurant "${restaurantId}" was not found.`, 404);
    }
    // Multi-restaurant restore (ADV-19): promote saved -> active WITHOUT archiving other active carts!
    if (this.repo.restoreSavedCart) {
      const res = await this.repo.restoreSavedCart(auth.userId, restaurantId);
      if (!res.ok) {
        throw new DomainError(
          res.code,
          res.message,
          res.code === 'CART_RESTORE_CONFLICT' ? 409 : 404
        );
      }
      await this.recomputeAndPersistCart(auth, res.cart.id);
      return this.viewCart(auth);
    }
    const existing = await this.repo.getActiveCart(auth.userId);
    const switched = await this.repo.replaceCartRestaurant(auth.userId, restaurantId);
    if (existing) await this.repo.invalidateCartConfirmations(existing.id);
    await this.repo.invalidateCartConfirmations(switched.id);
    await this.recomputeAndPersistCart(auth, switched.id);
    return this.viewCart(auth);
  }

  public async updateCartItem(
    auth: AuthContext,
    itemId: string,
    quantity: number,
    notes?: string
  ): Promise<CartView> {
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
      throw new DomainError('INVALID_QUANTITY', 'Quantity must be an integer between 0 and 50.', 400);
    }
    const { cart } = await this.repo.updateCartItemQuantity(auth.userId, itemId, quantity, notes);
    await this.recomputeAndPersistCart(auth, cart.id);
    if (this.repo.invalidateAllUserConfirmations) {
      await this.repo.invalidateAllUserConfirmations(auth.userId);
    } else {
      await this.repo.invalidateCartConfirmations(cart.id);
    }
    return this.viewCart(auth);
  }

  public async removeCartItem(auth: AuthContext, itemId: string): Promise<CartView> {
    const cart = await this.repo.removeCartItem(auth.userId, itemId);
    await this.recomputeAndPersistCart(auth, cart.id);
    if (this.repo.invalidateAllUserConfirmations) {
      await this.repo.invalidateAllUserConfirmations(auth.userId);
    } else {
      await this.repo.invalidateCartConfirmations(cart.id);
    }
    return this.viewCart(auth);
  }

  public async clearCart(auth: AuthContext): Promise<CartView> {
    const cart = await this.repo.clearCart(auth.userId);
    if (this.repo.invalidateAllUserConfirmations) {
      await this.repo.invalidateAllUserConfirmations(auth.userId);
    } else if (cart) {
      await this.repo.invalidateCartConfirmations(cart.id);
    }
    return this.viewCart(auth);
  }

  private async recomputeAndPersistCart(_auth: AuthContext, cartId: string): Promise<void> {
    const items = await this.repo.getCartItems(cartId);
    const dishes = await this.repo.getDishesByIds(items.map((i) => i.dish_id));
    const dishMap = new Map(dishes.map((d) => [d.id, d]));

    const lines = items.map((it) => {
      const liveDish = dishMap.get(it.dish_id);
      return {
        unitPricePaise: liveDish ? liveDish.price_paise : it.unit_price_paise,
        quantity: it.quantity,
      };
    });

    const totals = computeOrderTotals(lines, this.config.pricingPolicy);
    await this.repo.saveCartTotals(
      cartId,
      {
        subtotal_paise: totals.subtotalPaise,
        delivery_fee_paise: totals.deliveryFeePaise,
        tax_paise: totals.taxPaise,
        total_paise: totals.totalPaise,
      },
      true
    );
  }

  // ---------------------------------------------------------------------------
  // Tool 4: view_cart (aggregated multi-restaurant basket with groups[])
  // ---------------------------------------------------------------------------
  public async viewCart(auth: AuthContext): Promise<CartView> {
    const activeCarts = this.repo.listActiveCarts
      ? await this.repo.listActiveCarts(auth.userId)
      : [];
    const fallbackSingle = activeCarts.length === 0 ? await this.repo.getActiveCart(auth.userId) : null;
    const candidateCarts = activeCarts.length > 0 ? activeCarts : fallbackSingle ? [fallbackSingle] : [];

    const groups: CartGroupView[] = [];
    const allItems: CartItemView[] = [];
    const allIssues: string[] = [];
    const allDietWarnings: string[] = [];
    let combinedSubtotal = 0;
    let combinedDeliveryFee = 0;
    let combinedTax = 0;
    let combinedTotal = 0;
    let vegTotal = 0;
    let nonvegTotal = 0;
    let eggTotal = 0;
    let unknownTotal = 0;
    let jainTotal = 0;

    for (const cart of candidateCarts) {
      if (!cart.restaurant_id) continue;
      const items = await this.repo.getCartItems(cart.id);
      if (items.length === 0) continue;

      const restaurant = await this.repo.getRestaurantById(cart.restaurant_id);
      if (!restaurant) continue;

      const dishes = await this.repo.getDishesByIds(items.map((i) => i.dish_id));
      const dishMap = new Map(dishes.map((d) => [d.id, d]));
      const ctx = this.createCtx(auth, 'get_menu');
    this.policyEngine.isolateCatalogueDescription(ctx, restaurant.id, restaurant.description);
    const hours = evaluateRestaurantHours(restaurant, { now: this.config.clock.now() });

      const issues: string[] = [];
      const dietWarnings: string[] = [];
      if (!hours.accepts_orders) {
        issues.push(`${restaurant.name} is currently closed.`);
      }

      const cartItems: CartItemView[] = [];
      const lines: Array<{ unitPricePaise: number; quantity: number }> = [];
      let maxPrep = 0;
      let vegCount = 0;
      let nonvegCount = 0;
      let eggCount = 0;
      let unknownCount = 0;
      let jainCount = 0;

      for (const it of items) {
        const dish = dishMap.get(it.dish_id);
        if (!dish) {
          issues.push(`Dish ${it.dish_id} is no longer in the catalogue.`);
          continue;
        }
        if (!dish.is_available) {
          issues.push(`${dish.name} (${restaurant.name}) is currently unavailable.`);
        }
        const safety = evaluateDishSafety(auth.profile, dish);
        if (!safety.eligible) {
          issues.push(`${dish.name} (${restaurant.name}): ${safety.reasons.join(' ')}`);
        }
        if (safety.diet_warning) {
          dietWarnings.push(`${dish.name} (${restaurant.name}): ${safety.diet_warning}`);
        }
        if (dish.veg_type === 'veg') {
          vegCount += it.quantity;
          if (dish.jain_friendly === true) jainCount += it.quantity;
        } else if (dish.veg_type === 'nonveg') {
          nonvegCount += it.quantity;
        } else if (dish.veg_type === 'egg') {
          eggCount += it.quantity;
        } else {
          unknownCount += it.quantity;
        }

        const liveUnit = dish.price_paise;
        const lineTotal = liveUnit * it.quantity;
        lines.push({ unitPricePaise: liveUnit, quantity: it.quantity });
        maxPrep = Math.max(maxPrep, dish.prep_minutes);

        const mappedItem: CartItemView = {
          id: it.id,
          dish_id: dish.id,
          dish_name: dish.name,
          restaurant_id: restaurant.id,
          restaurant_name: restaurant.name,
          veg_type: dish.veg_type,
          jain_friendly: dish.jain_friendly,
          allergens: dish.allergens,
          spice_level: dish.spice_level,
          quantity: it.quantity,
          unit_price_paise: liveUnit,
          unit_price_rupees: paiseToRupees(liveUnit),
          unit_price_formatted: formatInrFromPaise(liveUnit),
          line_total_paise: lineTotal,
          line_total_rupees: paiseToRupees(lineTotal),
          line_total_formatted: formatInrFromPaise(lineTotal),
          notes: it.notes,
          is_available: dish.is_available,
        };
        cartItems.push(mappedItem);
        allItems.push(mappedItem);
      }

      const totals = computeOrderTotals(lines, this.config.pricingPolicy);
      const eta = calculateEta(
        maxPrep,
        { lat: restaurant.lat, lng: restaurant.lng },
        auth.profile,
        this.config.etaPolicy,
        restaurant.city
      );
      if (eta.cross_city && eta.cross_city_warning) {
        issues.push(eta.cross_city_warning);
      }

      combinedSubtotal += totals.subtotalPaise;
      combinedDeliveryFee += totals.deliveryFeePaise;
      combinedTax += totals.taxPaise;
      combinedTotal += totals.totalPaise;
      vegTotal += vegCount;
      nonvegTotal += nonvegCount;
      eggTotal += eggCount;
      unknownTotal += unknownCount;
      jainTotal += jainCount;
      allIssues.push(...issues);
      allDietWarnings.push(...dietWarnings);

      groups.push({
        cart_id: cart.id,
        cart_version: cart.cart_version,
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          hours,
        },
        items: cartItems,
        item_count: cartItems.reduce((acc, it) => acc + it.quantity, 0),
        subtotal_paise: totals.subtotalPaise,
        subtotal_rupees: paiseToRupees(totals.subtotalPaise),
        subtotal_formatted: formatInrFromPaise(totals.subtotalPaise),
        delivery_fee_paise: totals.deliveryFeePaise,
        delivery_fee_rupees: paiseToRupees(totals.deliveryFeePaise),
        delivery_fee_formatted: formatInrFromPaise(totals.deliveryFeePaise),
        tax_paise: totals.taxPaise,
        tax_rupees: paiseToRupees(totals.taxPaise),
        tax_formatted: formatInrFromPaise(totals.taxPaise),
        total_paise: totals.totalPaise,
        total_rupees: paiseToRupees(totals.totalPaise),
        total_formatted: formatInrFromPaise(totals.totalPaise),
        eta,
        safety_summary: {
          all_eligible: issues.length === 0,
          issues,
          ...(dietWarnings.length > 0 ? { diet_warnings: dietWarnings } : {}),
          diet_enforcement_mode: auth.profile.diet_enforcement_mode ?? 'strict',
          disclaimer: ALLERGEN_DISCLAIMER,
        },
        dietary_composition: {
          veg_count: vegCount,
          nonveg_count: nonvegCount,
          egg_count: eggCount,
          unknown_count: unknownCount,
          jain_count: jainCount,
          is_mixed: vegCount > 0 && (nonvegCount > 0 || eggCount > 0),
        },
      });
    }

    if (groups.length === 0) {
      return emptyCartView(this.config);
    }

    const basketVersion = groups
      .map((g) => `${g.cart_id}:${g.cart_version}`)
      .sort()
      .join('|');
    const singleGroup = groups.length === 1 ? groups[0]! : null;
    const requiresHighValueAck = combinedTotal > this.config.pricingPolicy.highValueThresholdPaise;

    return {
      cart_id: singleGroup ? singleGroup.cart_id : groups[0]!.cart_id,
      cart_version: singleGroup ? singleGroup.cart_version : groups.reduce((acc, g) => acc + g.cart_version, 0),
      basket_version: basketVersion,
      restaurant_count: groups.length,
      groups,
      restaurant: singleGroup ? singleGroup.restaurant : null,
      items: allItems,
      item_count: allItems.reduce((acc, it) => acc + it.quantity, 0),
      subtotal_paise: combinedSubtotal,
      subtotal_rupees: paiseToRupees(combinedSubtotal),
      subtotal_formatted: formatInrFromPaise(combinedSubtotal),
      delivery_fee_paise: combinedDeliveryFee,
      delivery_fee_rupees: paiseToRupees(combinedDeliveryFee),
      delivery_fee_formatted: formatInrFromPaise(combinedDeliveryFee),
      tax_paise: combinedTax,
      tax_rupees: paiseToRupees(combinedTax),
      tax_formatted: formatInrFromPaise(combinedTax),
      total_paise: combinedTotal,
      total_rupees: paiseToRupees(combinedTotal),
      total_formatted: formatInrFromPaise(combinedTotal),
      eta: singleGroup ? singleGroup.eta : null,
      requires_high_value_ack: requiresHighValueAck,
      high_value_threshold_rupees: paiseToRupees(this.config.pricingPolicy.highValueThresholdPaise),
      safety_summary: {
        all_eligible: allIssues.length === 0,
        issues: allIssues,
        ...(allDietWarnings.length > 0 ? { diet_warnings: allDietWarnings } : {}),
        diet_enforcement_mode: auth.profile.diet_enforcement_mode ?? 'strict',
        disclaimer: ALLERGEN_DISCLAIMER,
      },
      dietary_composition: {
        veg_count: vegTotal,
        nonveg_count: nonvegTotal,
        egg_count: eggTotal,
        unknown_count: unknownTotal,
        jain_count: jainTotal,
        is_mixed: vegTotal > 0 && (nonvegTotal > 0 || eggTotal > 0),
      },
      budget_warning:
        auth.profile.default_budget_paise !== null && combinedTotal > auth.profile.default_budget_paise
          ? (() => {
              const savedPaise = auth.profile.default_budget_paise!;
              const excessPaise = combinedTotal - savedPaise;
              return {
                budget_exceeded: true,
                saved_budget_paise: savedPaise,
                saved_budget_rupees: paiseToRupees(savedPaise),
                saved_budget_formatted: formatInrFromPaise(savedPaise),
                total_paise: combinedTotal,
                total_rupees: paiseToRupees(combinedTotal),
                total_formatted: formatInrFromPaise(combinedTotal),
                excess_paise: excessPaise,
                excess_rupees: paiseToRupees(excessPaise),
                excess_formatted: formatInrFromPaise(excessPaise),
                message: `Your basket total is ${formatInrFromPaise(combinedTotal)}, which exceeds your usual budget of ${formatInrFromPaise(savedPaise)} by ${formatInrFromPaise(excessPaise)}. You can modify your cart or authorize a one-time budget at checkout.`,
              } satisfies BudgetWarning;
            })()
          : null,
    };
  }

  // ---------------------------------------------------------------------------
  // Tool 5: preview_order (aggregate multi-restaurant preview + validation)
  // ---------------------------------------------------------------------------
  public async previewOrder(
    auth: AuthContext,
    input: PreviewOrderInput
  ): Promise<OrderPreviewResult> {
    // Always reload authoritative profile from DB (ADV-25: never trust stale session/frontend profile!)
    const freshProfile = await this.repo.getProfile(auth.userId);
    auth = freshProfile ? { ...auth, profile: freshProfile } : auth;
    const ctx = this.createCtx(auth, 'preview_order');
    const cartView = await this.viewCart(auth);
    const allGroups = cartView.groups ?? [];
    if (allGroups.length === 0 || cartView.items.length === 0) {
      throw new DomainError('EMPTY_CART', 'Your basket is empty. Add items before previewing an order.', 400);
    }

    const filterIds = input.restaurant_ids ? new Set(input.restaurant_ids.map((id) => id.trim())) : null;
    const selectedGroups = filterIds
      ? allGroups.filter((g) => filterIds.has(g.restaurant.id))
      : allGroups;

    if (selectedGroups.length === 0) {
      throw new DomainError('EMPTY_CART', 'No active items found for the selected restaurant(s).', 400);
    }

    let combinedSubtotal = 0;
    let combinedDeliveryFee = 0;
    let combinedTax = 0;
    let combinedTotal = 0;
    let combinedItemCount = 0;

    const previewGroups: OrderPreviewGroup[] = [];
    const cartRefs: CheckoutConfirmationCartRef[] = [];
    const validationSummary: string[] = [];

    for (const grp of selectedGroups) {
      const rawCart = this.repo.getActiveCartForRestaurant
        ? await this.repo.getActiveCartForRestaurant(auth.userId, grp.restaurant.id)
        : await this.repo.getActiveCart(auth.userId);
      const rawRestaurant = await this.repo.getRestaurantById(grp.restaurant.id);
      if (!rawCart || !rawRestaurant) {
        throw new DomainError('RESTAURANT_NOT_FOUND', `Restaurant ${grp.restaurant.name} could not be loaded.`, 404);
      }
      const rawItems = await this.repo.getCartItems(rawCart.id);
      const rawDishes = await this.repo.getDishesByIds(rawItems.map((i) => i.dish_id));
      const dishMap = new Map(rawDishes.map((d) => [d.id, d]));

      // Enforce delivery city serviceability (never fake cross-city delivery)
      if (grp.eta.cross_city) {
        throw new DomainError(
          'CROSS_CITY_DELIVERY_UNSUPPORTED',
          grp.eta.cross_city_warning ??
            `Cross-city delivery from ${rawRestaurant.name} (${rawRestaurant.city}) to ${auth.profile.city} is not supported. Remove this restaurant group to continue.`,
          422,
          { restaurant_id: rawRestaurant.id, restaurant_city: rawRestaurant.city, customer_city: auth.profile.city }
        );
      }

      // Per-restaurant PolicyEngine validation (hours, availability, diet, allergens; aggregate budget enforced below)
      this.policyEngine.assertCanPreviewOrder(ctx, {
        restaurant: rawRestaurant,
        cart: rawCart,
        items: rawItems,
        dishesById: dishMap,
        totalPaise: grp.total_paise,
        enforceBudget: false,
      });

      combinedSubtotal += grp.subtotal_paise;
      combinedDeliveryFee += grp.delivery_fee_paise;
      combinedTax += grp.tax_paise;
      combinedTotal += grp.total_paise;
      combinedItemCount += grp.item_count;

      previewGroups.push({
        cart_id: grp.cart_id,
        cart_version: grp.cart_version,
        restaurant: {
          id: grp.restaurant.id,
          name: grp.restaurant.name,
          city: grp.restaurant.city,
          cuisine: grp.restaurant.cuisine,
        },
        items: grp.items,
        item_count: grp.item_count,
        subtotal_paise: grp.subtotal_paise,
        subtotal_rupees: grp.subtotal_rupees,
        subtotal_formatted: grp.subtotal_formatted,
        delivery_fee_paise: grp.delivery_fee_paise,
        delivery_fee_rupees: grp.delivery_fee_rupees,
        delivery_fee_formatted: grp.delivery_fee_formatted,
        tax_paise: grp.tax_paise,
        tax_rupees: grp.tax_rupees,
        tax_formatted: grp.tax_formatted,
        total_paise: grp.total_paise,
        total_rupees: grp.total_rupees,
        total_formatted: grp.total_formatted,
        eta: grp.eta,
      });

      cartRefs.push({
        cart_id: grp.cart_id,
        cart_version: grp.cart_version,
        restaurant_id: grp.restaurant.id,
        subtotal_paise: grp.subtotal_paise,
        delivery_fee_paise: grp.delivery_fee_paise,
        tax_paise: grp.tax_paise,
        total_paise: grp.total_paise,
        eta_minutes: grp.eta.eta_minutes,
        eta_is_approximate: grp.eta.eta_is_approximate,
        items: grp.items.map((it) => ({
          dish_id: it.dish_id,
          dish_name: it.dish_name,
          quantity: it.quantity,
          unit_price_paise: it.unit_price_paise,
        })),
      });

      validationSummary.push(
        `${grp.restaurant.name} is open (${grp.eta.label}); ${grp.items.length} dish(es) verified.`
      );
    }

    // Authoritative AGGREGATE budget policy across ALL selected restaurants combined.
    // Bare explicit_budget_rupees can tighten (lower cap) but NEVER silently raise saved default_budget_paise.
    const basketFingerprint = computeBasketFingerprint(cartRefs);
    const savedBudgetPaise = auth.profile.default_budget_paise ?? null;
    const activeBudgetAuth = this.repo.findActiveAuthorizedBudget
      ? await this.repo.findActiveAuthorizedBudget({
          userId: auth.userId,
          basketFingerprint,
          profileBudgetPaise: savedBudgetPaise,
        })
      : null;

    const budgetDecision = evaluateOrderTotalBudget({
      totalPaise: combinedTotal,
      profileDefaultBudgetPaise: savedBudgetPaise,
      authorizedOneTimeBudgetPaise: activeBudgetAuth?.authorized_budget_paise ?? null,
      explicitOrderTotalCapPaise:
        input.explicit_budget_rupees !== undefined
          ? rupeesToPaise(input.explicit_budget_rupees)
          : undefined,
      requireAuthorizationForDefault: true,
      now: ctx.now,
    });
    void this.policyEngine.auditSink.record({
      timestamp: ctx.now.toISOString(),
      trace_id: ctx.traceId,
      user_id: auth.userId,
      operation: 'preview_order',
      entity_type: 'cart',
      entity_id: cartRefs[0]?.cart_id ?? null,
      policy_name: 'BUDGET_POLICY',
      decision: budgetDecision.allowed ? 'allow' : 'deny',
      reason_code: budgetDecision.reason_code,
      policy_version: budgetDecision.policy_version,
      metadata: {
        total_paise: combinedTotal,
        saved_budget_paise: savedBudgetPaise,
        authorized_budget_paise: activeBudgetAuth?.authorized_budget_paise ?? null,
      },
    });

    if (!budgetDecision.allowed) {
      if (budgetDecision.reason_code === 'BUDGET_OVERRIDE_REQUIRED' && savedBudgetPaise !== null) {
        const excessPaise = combinedTotal - savedBudgetPaise;
        let challenge: BudgetAuthorizationChallenge | undefined;
        if (this.repo.createBudgetAuthorizationChallenge) {
          const { rawToken: challToken, tokenHash: challHash } = generateBudgetChallengeToken();
          const storedChall = await this.repo.createBudgetAuthorizationChallenge({
            user_id: auth.userId,
            token_hash: challHash,
            basket_fingerprint: basketFingerprint,
            cart_ids: cartRefs.map((r) => r.cart_id),
            profile_budget_paise_snapshot: savedBudgetPaise,
            required_amount_paise: combinedTotal,
            ttl_seconds: this.config.confirmationTtlSeconds,
          });
          challenge = {
            challenge_id: challToken,
            expires_at: storedChall.expires_at,
            saved_budget_paise: savedBudgetPaise,
            saved_budget_rupees: paiseToRupees(savedBudgetPaise),
            saved_budget_formatted: formatInrFromPaise(savedBudgetPaise),
            required_amount_paise: combinedTotal,
            required_amount_rupees: paiseToRupees(combinedTotal),
            required_amount_formatted: formatInrFromPaise(combinedTotal),
            excess_paise: excessPaise,
            excess_rupees: paiseToRupees(excessPaise),
            excess_formatted: formatInrFromPaise(excessPaise),
            basket_fingerprint: basketFingerprint,
            restaurant_count: previewGroups.length,
            message: `Your cart total is ${formatInrFromPaise(combinedTotal)}, which exceeds your usual budget of ${formatInrFromPaise(savedBudgetPaise)} by ${formatInrFromPaise(excessPaise)}. Would you like to keep the ${formatInrFromPaise(savedBudgetPaise)} budget and modify your cart, or authorize ${formatInrFromPaise(combinedTotal)} for this order only?`,
          };
        }
        throw new PolicyError(budgetDecision, challenge ? { challenge } : undefined);
      }
      throw new PolicyError(budgetDecision);
    }

    if (activeBudgetAuth && activeBudgetAuth.authorized_budget_paise !== null) {
      validationSummary.push(
        `One-time budget authorized: ${formatInrFromPaise(activeBudgetAuth.authorized_budget_paise)} (saved default remains ${savedBudgetPaise !== null ? formatInrFromPaise(savedBudgetPaise) : 'unset'}).`
      );
    }

    if (auth.profile.allergens.length > 0) {
      validationSummary.push(
        `No listed conflicts for declared allergen(s): ${auth.profile.allergens.join(', ')}.`
      );
    }
    const requiresHighValueAck = combinedTotal > this.config.pricingPolicy.highValueThresholdPaise;
    if (requiresHighValueAck) {
      validationSummary.push(
        `Combined total exceeds ${formatInrFromPaise(this.config.pricingPolicy.highValueThresholdPaise)}; explicit high-value acknowledgement is required.`
      );
    }

    const { rawToken, tokenHash } = generateConfirmationToken();
    const fallbackExpiresAt = computeExpiryIso(this.config.confirmationTtlSeconds, this.config.clock.now());
    let finalExpiresAt = fallbackExpiresAt;
    const deliveryAddress =
      input.delivery_address?.trim() ||
      auth.profile.delivery_address.trim() ||
      `${auth.profile.city} (city-level fallback — please update delivery address)`;

    if (this.repo.createCheckoutConfirmation) {
      const storedConf = await this.repo.createCheckoutConfirmation({
        user_id: auth.userId,
        token_hash: tokenHash,
        cart_ids: cartRefs.map((r) => r.cart_id),
        cart_refs: cartRefs,
        subtotal_paise: combinedSubtotal,
        delivery_fee_paise: combinedDeliveryFee,
        tax_paise: combinedTax,
        total_paise: combinedTotal,
        delivery_address_snapshot: deliveryAddress,
        delivery_city_snapshot: auth.profile.city,
        requires_high_value_ack: requiresHighValueAck,
        high_value_acknowledged: false,
        budget_authorization_id: activeBudgetAuth?.id ?? null,
        profile_policy_version: auth.profile.policy_version ?? 1,
        basket_revision: basketFingerprint,
        expires_at: fallbackExpiresAt,
        ttl_seconds: this.config.confirmationTtlSeconds,
      });
      finalExpiresAt = storedConf.expires_at;
    } else {
      const first = previewGroups[0]!;
      await this.repo.createConfirmation({
        user_id: auth.userId,
        cart_id: first.cart_id,
        cart_version: first.cart_version,
        restaurant_id: first.restaurant.id,
        token_hash: tokenHash,
        cart_snapshot: {
          items: first.items.map((it) => ({
            dish_id: it.dish_id,
            dish_name: it.dish_name,
            quantity: it.quantity,
            unit_price_paise: it.unit_price_paise,
          })),
        },
        subtotal_paise: first.subtotal_paise,
        delivery_fee_paise: first.delivery_fee_paise,
        tax_paise: first.tax_paise,
        total_paise: first.total_paise,
        eta_minutes: first.eta.eta_minutes,
        eta_is_approximate: first.eta.eta_is_approximate,
        delivery_address_snapshot: deliveryAddress,
        delivery_city_snapshot: auth.profile.city,
        requires_high_value_ack: requiresHighValueAck,
        high_value_acknowledged: false,
        expires_at: fallbackExpiresAt,
      });
    }

    const firstGroup = previewGroups[0]!;
    const isMulti = previewGroups.length > 1;
    const basketVersion = previewGroups
      .map((g) => `${g.cart_id}:${g.cart_version}`)
      .sort()
      .join('|');

    const budgetAuthView: ActiveBudgetAuthorizationView | null =
      activeBudgetAuth && activeBudgetAuth.authorized_budget_paise !== null
        ? {
            id: activeBudgetAuth.id,
            authorized_budget_paise: activeBudgetAuth.authorized_budget_paise,
            authorized_budget_rupees: paiseToRupees(activeBudgetAuth.authorized_budget_paise),
            authorized_budget_formatted: formatInrFromPaise(activeBudgetAuth.authorized_budget_paise),
            saved_budget_paise: savedBudgetPaise,
            saved_budget_rupees: savedBudgetPaise !== null ? paiseToRupees(savedBudgetPaise) : null,
            saved_budget_formatted: savedBudgetPaise !== null ? formatInrFromPaise(savedBudgetPaise) : null,
            expires_at: activeBudgetAuth.expires_at,
            status: 'authorized',
            authorization_source: activeBudgetAuth.authorization_source ?? 'rest_ui',
          }
        : null;

    return {
      confirmation_id: rawToken,
      expires_at: finalExpiresAt,
      ttl_seconds: this.config.confirmationTtlSeconds,
      cart_id: firstGroup.cart_id,
      cart_version: firstGroup.cart_version,
      basket_version: basketVersion,
      restaurant_count: previewGroups.length,
      item_count: combinedItemCount,
      is_multi_restaurant: isMulti,
      separate_delivery_notice: isMulti
        ? `This combined checkout creates ${previewGroups.length} independent restaurant orders. Separate kitchens prepare and deliver them on separate ETAs.`
        : null,
      groups: previewGroups,
      restaurant: isMulti
        ? {
            id: 'MULTI',
            name: `${previewGroups.length} restaurants`,
            city: auth.profile.city,
            cuisine: 'Multiple',
          }
        : firstGroup.restaurant,
      items: previewGroups.flatMap((g) => g.items),
      subtotal_paise: combinedSubtotal,
      subtotal_rupees: paiseToRupees(combinedSubtotal),
      subtotal_formatted: formatInrFromPaise(combinedSubtotal),
      delivery_fee_paise: combinedDeliveryFee,
      delivery_fee_rupees: paiseToRupees(combinedDeliveryFee),
      delivery_fee_formatted: formatInrFromPaise(combinedDeliveryFee),
      tax_paise: combinedTax,
      tax_rupees: paiseToRupees(combinedTax),
      tax_formatted: formatInrFromPaise(combinedTax),
      total_paise: combinedTotal,
      total_rupees: paiseToRupees(combinedTotal),
      total_formatted: formatInrFromPaise(combinedTotal),
      eta: firstGroup.eta,
      delivery_address: deliveryAddress,
      delivery_city: auth.profile.city,
      requires_high_value_ack: requiresHighValueAck,
      high_value_threshold_rupees: paiseToRupees(this.config.pricingPolicy.highValueThresholdPaise),
      high_value_warning: requiresHighValueAck
        ? `This checkout totals ${formatInrFromPaise(combinedTotal)}, which exceeds the ₹2,000 high-value threshold. Please confirm again explicitly to proceed.`
        : null,
      budget_authorization: budgetAuthView,
      safety_disclaimer: ALLERGEN_DISCLAIMER,
      validation_summary: validationSummary,
    };
  }

  // ---------------------------------------------------------------------------
  // Trusted One-Time Checkout Budget Authorization (NEVER exposed as MCP tool!)
  // ---------------------------------------------------------------------------
  public async authorizeCheckoutBudget(
    auth: AuthContext,
    input: {
      challenge_id: string;
      authorized_budget_rupees: number;
      explicit_confirm: true;
      conversation_id?: string;
    },
    source: 'rest_ui' | 'genie_chat'
  ): Promise<ActiveBudgetAuthorizationView> {
    if (!this.repo.authorizeBudgetChallenge) {
      throw new DomainError('NOT_SUPPORTED', 'Budget authorization storage is unavailable.', 501);
    }
    if (!input.explicit_confirm) {
      throw new DomainError('EXPLICIT_CONFIRMATION_REQUIRED', 'Explicit user confirmation is required to authorize a one-time budget.', 400);
    }
    const tokenHash = hashConfirmationToken(input.challenge_id.trim());
    const authorizedPaise = rupeesToPaise(input.authorized_budget_rupees);
    const res = await this.repo.authorizeBudgetChallenge({
      userId: auth.userId,
      tokenHash,
      authorizedBudgetPaise: authorizedPaise,
      source,
      conversationId: input.conversation_id ?? null,
    });
    if (!res.ok) {
      throw new DomainError(res.code, res.message, mapRpcErrorStatus(res.code));
    }
    const a = res.authorization;
    return {
      id: a.id,
      authorized_budget_paise: a.authorized_budget_paise ?? authorizedPaise,
      authorized_budget_rupees: paiseToRupees(a.authorized_budget_paise ?? authorizedPaise),
      authorized_budget_formatted: formatInrFromPaise(a.authorized_budget_paise ?? authorizedPaise),
      saved_budget_paise: a.profile_budget_paise_snapshot,
      saved_budget_rupees: a.profile_budget_paise_snapshot !== null ? paiseToRupees(a.profile_budget_paise_snapshot) : null,
      saved_budget_formatted: a.profile_budget_paise_snapshot !== null ? formatInrFromPaise(a.profile_budget_paise_snapshot) : null,
      expires_at: a.expires_at,
      status: 'authorized',
      authorization_source: source,
    };
  }

  public async revokePendingBudgetAuthorizations(auth: AuthContext): Promise<void> {
    await this.repo.invalidateUserBudgetAuthorizations?.(auth.userId);
  }

  // ---------------------------------------------------------------------------
  // Tool 6: place_order (atomic parent order_group + N child restaurant orders)
  // ---------------------------------------------------------------------------
  public async placeOrderGroup(auth: AuthContext, input: PlaceOrderInput): Promise<OrderGroupView> {
    if (!input.confirmation_id || input.confirmation_id.trim().length < 10) {
      throw new DomainError(
        'INVALID_CONFIRMATION',
        'A valid confirmation_id generated by preview_order is required to place an order.',
        400
      );
    }

    const tokenHash = hashConfirmationToken(input.confirmation_id.trim());
    const aggConf = this.repo.getCheckoutConfirmationByHash
      ? await this.repo.getCheckoutConfirmationByHash(tokenHash)
      : null;

    if (aggConf && this.repo.placeOrderGroupFromConfirmation) {
      const ctx = this.createCtx(auth, 'place_order');
      const liveProfile = await this.repo.getProfile(auth.userId);
      const authForPolicy: AuthContext = liveProfile ? { ...auth, profile: liveProfile } : auth;
      const ctxLive = this.createCtx(authForPolicy, 'place_order');

      // Only execute Node-side pre-flight policy checks when the confirmation is still live/unconsumed/owned
      // (already-consumed / invalidated / expired / foreign confirmations go straight to the atomic RPC
      //  so concurrent races always return deterministic CONFIRMATION_ALREADY_USED / CONFIRMATION_FORBIDDEN!).
      const preflightApplicable =
        aggConf.user_id === auth.userId &&
        !aggConf.consumed_at &&
        !aggConf.invalidated_at;

      const openRestaurantIds: string[] = [];
      const policyGroups: Parameters<GuardrailPolicyEngine['assertCanPlaceOrderGroup']>[1]['groups'] = [];
      let liveAllValid = true;
      for (const ref of aggConf.cart_refs) {
        const rest = await this.repo.getRestaurantById(ref.restaurant_id);
        if (rest && evaluateRestaurantHours(rest, { now: this.config.clock.now() }).accepts_orders) {
          openRestaurantIds.push(rest.id);
        }
        if (preflightApplicable && rest) {
          const cart = this.repo.getActiveCartForRestaurant
            ? await this.repo.getActiveCartForRestaurant(auth.userId, ref.restaurant_id)
            : await this.repo.getActiveCart(auth.userId);
          if (!cart || cart.id !== ref.cart_id || cart.cart_version !== ref.cart_version) {
            liveAllValid = false;
            continue;
          }
          const items = await this.repo.getCartItems(cart.id);
          const dishes = items.length > 0 ? await this.repo.getDishesByIds(items.map((i) => i.dish_id)) : [];
          const dishesById = new Map(dishes.map((d) => [d.id, d]));
          policyGroups.push({ cart, restaurant: rest, items, dishesById });
        } else {
          liveAllValid = false;
        }
      }

      if (preflightApplicable && liveAllValid && policyGroups.length === aggConf.cart_refs.length) {
        const boundBudgetAuth =
          aggConf.budget_authorization_id && this.repo.getBudgetAuthorizationById
            ? await this.repo.getBudgetAuthorizationById(aggConf.budget_authorization_id)
            : null;
        const authorizedPaise =
          boundBudgetAuth &&
          boundBudgetAuth.user_id === auth.userId &&
          boundBudgetAuth.status === 'authorized' &&
          !boundBudgetAuth.consumed_at &&
          !boundBudgetAuth.invalidated_at &&
          boundBudgetAuth.profile_budget_paise_snapshot === (authForPolicy.profile.default_budget_paise ?? null)
            ? boundBudgetAuth.authorized_budget_paise
            : null;

        // NODE-SIDE GUARDRAIL POLICY ENGINE GATE (diet, allergens, hours, availability, aggregate budget, HV ack + DB audit event!)
        this.policyEngine.assertCanPlaceOrderGroup(ctxLive, {
          groups: policyGroups,
          totalPaise: aggConf.total_paise,
          authorizedOneTimeBudgetPaise: authorizedPaise,
          highValueAcknowledged: Boolean(input.high_value_acknowledged),
          confirmationId: aggConf.id,
        });
      }
      void ctx;

      const rpcRes = await this.repo.placeOrderGroupFromConfirmation({
        userId: auth.userId,
        tokenHash,
        highValueAcknowledged: Boolean(input.high_value_acknowledged),
        simulatorIntervalSeconds: this.config.simulatorIntervalSeconds,
        openRestaurantIds,
      });

      if (!rpcRes.ok) {
        throw new DomainError(
          rpcRes.code,
          rpcRes.message,
          mapRpcErrorStatus(rpcRes.code),
          rpcRes.total_paise
            ? {
                total_paise: rpcRes.total_paise,
                threshold_rupees: paiseToRupees(this.config.pricingPolicy.highValueThresholdPaise),
              }
            : undefined
        );
      }

      const childViews: OrderView[] = [];
      for (const o of rpcRes.orders) {
        const items = await this.repo.getOrderItems(o.id);
        const history = await this.repo.getOrderStatusEvents(o.id);
        childViews.push(buildOrderView(o, items, history));
      }
      return buildOrderGroupView(rpcRes.order_group, childViews);
    }

    // Legacy single-cart confirmation fallback (backward compatibility)
    const single = await this.placeOrderLegacy(auth, input);
    return {
      id: single.id,
      is_group: true,
      status: single.status,
      restaurant_count: 1,
      item_count: single.items.reduce((acc, it) => acc + it.quantity, 0),
      subtotal_paise: single.subtotal_paise,
      subtotal_rupees: single.subtotal_rupees,
      subtotal_formatted: single.subtotal_formatted,
      delivery_fee_paise: single.delivery_fee_paise,
      delivery_fee_rupees: single.delivery_fee_rupees,
      delivery_fee_formatted: single.delivery_fee_formatted,
      tax_paise: single.tax_paise,
      tax_rupees: single.tax_rupees,
      tax_formatted: single.tax_formatted,
      total_paise: single.total_paise,
      total_rupees: single.total_rupees,
      total_formatted: single.total_formatted,
      currency: 'INR',
      delivery_address: single.delivery_address,
      delivery_city: single.delivery_city,
      cancellable: single.cancellable,
      partially_cancellable: false,
      placed_at: single.placed_at,
      updated_at: single.updated_at,
      orders: [single],
    };
  }

  public async placeOrder(auth: AuthContext, input: PlaceOrderInput): Promise<OrderView | OrderGroupView> {
    const group = await this.placeOrderGroup(auth, input);
    if (group.orders.length === 1 && group.restaurant_count === 1) {
      return { ...group.orders[0]!, order_group_id: group.id };
    }
    return group;
  }

  private async placeOrderLegacy(auth: AuthContext, input: PlaceOrderInput): Promise<OrderView> {
    const ctx = this.createCtx(auth, 'place_order');
    const tokenHash = hashConfirmationToken(input.confirmation_id.trim());
    const conf = await this.repo.getConfirmationByHash(tokenHash);
    const cart = conf && this.repo.getActiveCartForRestaurant
      ? await this.repo.getActiveCartForRestaurant(auth.userId, conf.restaurant_id)
      : conf
        ? await this.repo.getActiveCart(auth.userId)
        : null;
    const rest = conf ? await this.repo.getRestaurantById(conf.restaurant_id) : null;
    const cartItems = cart ? await this.repo.getCartItems(cart.id) : [];
    const dishes = cartItems.length > 0 ? await this.repo.getDishesByIds(cartItems.map((i) => i.dish_id)) : [];
    const dishesById = new Map(dishes.map((d) => [d.id, d]));

    this.policyEngine.assertCanPlaceOrder(ctx, {
      confirmation: conf,
      cart,
      restaurant: rest,
      items: cartItems,
      dishesById,
      highValueAcknowledged: Boolean(input.high_value_acknowledged),
    });

    const withinOpenHours = rest
      ? evaluateRestaurantHours(rest, { now: this.config.clock.now() }).is_within_hours === true
      : false;

    const result = await this.repo.placeOrderFromConfirmation({
      userId: auth.userId,
      tokenHash,
      highValueAcknowledged: Boolean(input.high_value_acknowledged),
      simulatorIntervalSeconds: this.config.simulatorIntervalSeconds,
      withinOpenHours,
    });

    if (!result.ok) {
      throw new DomainError(
        result.code,
        result.message,
        mapRpcErrorStatus(result.code),
        result.total_paise
          ? {
              total_paise: result.total_paise,
              threshold_rupees: paiseToRupees(this.config.pricingPolicy.highValueThresholdPaise),
            }
          : undefined
      );
    }

    const items = await this.repo.getOrderItems(result.order.id);
    const history = await this.repo.getOrderStatusEvents(result.order.id);
    return buildOrderView(result.order, items, history);
  }

  private async syncOrderGroupStatus(orderGroupId: string | null | undefined): Promise<void> {
    if (!orderGroupId || !this.repo.getOrdersByGroupId || !this.repo.updateOrderGroupStatus) return;
    const children = await this.repo.getOrdersByGroupId(orderGroupId);
    if (children.length === 0) return;
    const nextStatus = computeOrderGroupStatus(children.map((c) => c.status));
    await this.repo.updateOrderGroupStatus(orderGroupId, nextStatus);
  }

  // ---------------------------------------------------------------------------
  // Tool 7: track_order (supports child order ID OR parent order_group ID)
  // ---------------------------------------------------------------------------
  public async trackOrder(auth: AuthContext, input: TrackOrderInput): Promise<OrderView> {
    const ctx = this.createCtx(auth, 'track_order');
    let order = await this.repo.getOrderById(input.order_id);
    this.policyEngine.assertCanTrackOrder(ctx, order, input.order_id);
    order = order!;

    const advanced = await this.repo.advanceOrderStatus(
      order.id,
      this.config.simulatorIntervalSeconds
    );
    if (advanced) {
      order = advanced;
      await this.syncOrderGroupStatus(order.order_group_id);
    }

    const items = await this.repo.getOrderItems(order.id);
    const history = await this.repo.getOrderStatusEvents(order.id);
    return buildOrderView(order, items, history);
  }

  public async trackOrderOrGroup(auth: AuthContext, input: TrackOrderInput): Promise<OrderView | OrderGroupView> {
    const order = await this.repo.getOrderById(input.order_id);
    if (order) {
      return this.trackOrder(auth, input);
    }
    return this.trackOrderGroup(auth, input.order_id);
  }

  public async trackOrderGroup(auth: AuthContext, orderGroupId: string): Promise<OrderGroupView> {
    if (!this.repo.getOrderGroupById || !this.repo.getOrdersByGroupId) {
      throw new DomainError('ORDER_NOT_FOUND', 'Order group not found.', 404);
    }
    const group = await this.repo.getOrderGroupById(orderGroupId);
    if (!group) {
      throw new DomainError('ORDER_NOT_FOUND', 'Checkout group not found.', 404);
    }
    if (group.user_id !== auth.userId) {
      throw new DomainError('ORDER_FORBIDDEN', 'You do not have access to this checkout group.', 403);
    }
    const children = await this.repo.getOrdersByGroupId(orderGroupId);
    const views: OrderView[] = [];
    for (const c of children) {
      const updated = (await this.repo.advanceOrderStatus(c.id, this.config.simulatorIntervalSeconds)) ?? c;
      const items = await this.repo.getOrderItems(updated.id);
      const history = await this.repo.getOrderStatusEvents(updated.id);
      views.push(buildOrderView(updated, items, history));
    }
    if (views.length > 0 && this.repo.updateOrderGroupStatus) {
      await this.repo.updateOrderGroupStatus(group.id, computeOrderGroupStatus(views.map((v) => v.status)));
    }
    return buildOrderGroupView(group, views);
  }

  public async listOrderGroups(auth: AuthContext, limit = 25): Promise<OrderGroupView[]> {
    if (!this.repo.listOrderGroups || !this.repo.getOrdersByGroupId) return [];
    const groups = await this.repo.listOrderGroups(auth.userId, limit);
    const out: OrderGroupView[] = [];
    for (const g of groups) {
      const children = await this.repo.getOrdersByGroupId(g.id);
      const views: OrderView[] = [];
      for (const c of children) {
        const updated = (await this.repo.advanceOrderStatus(c.id, this.config.simulatorIntervalSeconds)) ?? c;
        const items = await this.repo.getOrderItems(updated.id);
        const history = await this.repo.getOrderStatusEvents(updated.id);
        views.push(buildOrderView(updated, items, history));
      }
      if (views.length > 0 && this.repo.updateOrderGroupStatus) {
        await this.repo.updateOrderGroupStatus(g.id, computeOrderGroupStatus(views.map((v) => v.status)));
      }
      out.push(buildOrderGroupView(g, views));
    }
    return out;
  }

  public async listOrders(auth: AuthContext, limit = 25): Promise<OrderView[]> {
    const orders = await this.repo.listOrders(auth.userId, limit);
    const views: OrderView[] = [];
    for (const o of orders) {
      const updated = (await this.repo.advanceOrderStatus(
        o.id,
        this.config.simulatorIntervalSeconds
      )) ?? o;
      if (updated.order_group_id) await this.syncOrderGroupStatus(updated.order_group_id);
      const items = await this.repo.getOrderItems(updated.id);
      const history = await this.repo.getOrderStatusEvents(updated.id);
      views.push(buildOrderView(updated, items, history));
    }
    return views;
  }

  // ---------------------------------------------------------------------------
  // Tool 8: cancel_order (child order ID OR parent order_group ID)
  // ---------------------------------------------------------------------------
  public async cancelOrder(auth: AuthContext, input: CancelOrderInput): Promise<OrderView> {
    const ctx = this.createCtx(auth, 'cancel_order');
    const existing = await this.repo.getOrderById(input.order_id);
    this.policyEngine.assertCanCancelOrder(ctx, existing, input.order_id);

    const result = await this.repo.cancelOrder(
      auth.userId,
      input.order_id,
      input.reason ?? 'Cancelled by user.'
    );
    if (!result.ok) {
      throw new DomainError(
        result.code,
        result.message,
        mapRpcErrorStatus(result.code),
        result.status ? { status: result.status } : undefined
      );
    }
    await this.syncOrderGroupStatus(result.order.order_group_id);
    const items = await this.repo.getOrderItems(result.order.id);
    const history = await this.repo.getOrderStatusEvents(result.order.id);
    return buildOrderView(result.order, items, history);
  }

  public async cancelOrderOrGroup(auth: AuthContext, input: CancelOrderInput): Promise<OrderView | OrderGroupView> {
    const existing = await this.repo.getOrderById(input.order_id);
    if (existing) {
      return this.cancelOrder(auth, input);
    }
    return this.cancelOrderGroup(auth, input.order_id, input.reason ?? 'Cancelled by user.');
  }

  public async cancelOrderGroup(auth: AuthContext, orderGroupId: string, reason: string): Promise<OrderGroupView> {
    if (!this.repo.cancelOrderGroup) {
      throw new DomainError('ORDER_NOT_FOUND', 'Checkout group not found.', 404);
    }
    const res = await this.repo.cancelOrderGroup(auth.userId, orderGroupId, reason);
    if (!res.ok) {
      throw new DomainError(res.code, res.message, mapRpcErrorStatus(res.code), {
        ...(res.cancellable_orders ? { cancellable_orders: res.cancellable_orders } : {}),
        ...(res.non_cancellable_orders ? { non_cancellable_orders: res.non_cancellable_orders } : {}),
      });
    }
    const childViews: OrderView[] = [];
    for (const o of res.orders) {
      const items = await this.repo.getOrderItems(o.id);
      const history = await this.repo.getOrderStatusEvents(o.id);
      childViews.push(buildOrderView(o, items, history));
    }
    return buildOrderGroupView(res.order_group, childViews);
  }
}
