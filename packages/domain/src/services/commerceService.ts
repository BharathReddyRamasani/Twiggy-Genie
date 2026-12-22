import type {
  AddToCartInput,
  CancelOrderInput,
  CartItemView,
  CartView,
  Dish,
  DishSummary,
  GetMenuInput,
  OrderItemView,
  OrderPreviewResult,
  OrderView,
  PreviewOrderInput,
  PlaceOrderInput,
  Profile,
  Restaurant,
  RestaurantSearchResult,
  SearchRestaurantsInput,
  TrackOrderInput,
  UpdateProfileInput,
} from '@twiggy/contracts';
import { ALLERGEN_DISCLAIMER, normalizeAllergenList } from '../allergens.js';
import { SYSTEM_CLOCK, type Clock } from '../clock.js';
import {
  DEFAULT_CONFIRMATION_TTL_SECONDS,
  computeExpiryIso,
  generateConfirmationToken,
  hashConfirmationToken,
} from '../confirmation.js';
import { evaluateDishSafety } from '../diet.js';
import { DomainError } from '../errors.js';
import { DEFAULT_ETA_POLICY, calculateEta, type EtaPolicy } from '../eta.js';
import {
  GuardrailPolicyEngine,
  createPolicyContext,
  type PolicyAuditSink,
} from '../guardrails/index.js';
import { evaluateRestaurantHours } from '../hours.js';
import { isOrderCancellable } from '../lifecycle.js';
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
  CommerceRepository,
  StoredOrder,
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
    config.etaPolicy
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

function emptyCartView(config: CommerceServiceConfig): CartView {
  return {
    cart_id: null,
    cart_version: 0,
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
    case 'HIGH_VALUE_ACK_REQUIRED':
      return 409;
    case 'DIET_VIOLATION':
    case 'ALLERGEN_CONFLICT':
    case 'ALLERGEN_METADATA_UNKNOWN':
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

    return this.repo.upsertProfile({
      id: auth.userId,
      full_name: input.full_name ?? current?.full_name ?? '',
      city: input.city ?? current?.city ?? 'Bengaluru',
      delivery_address: input.delivery_address ?? current?.delivery_address ?? '',
      delivery_lat: input.delivery_lat !== undefined ? input.delivery_lat : current?.delivery_lat ?? null,
      delivery_lng: input.delivery_lng !== undefined ? input.delivery_lng : current?.delivery_lng ?? null,
      diet: input.diet ?? current?.diet ?? 'veg',
      allergens,
      default_budget_paise: budgetPaise,
      is_eval_user: current?.is_eval_user ?? false,
    });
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
        this.config.etaPolicy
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
        description_untrusted: r.description,
        rating: r.rating,
        price_band: r.price_band,
        hours,
        eta: restaurantEta,
        matching_dishes: matchingDishes.slice(0, 5),
        excluded_count: excludedCount,
      });
    }

    // Sort: query relevance desc, open restaurants first, rating desc, ETA asc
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
      if (b.rating !== a.rating) return b.rating - a.rating;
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
      rating: number;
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
      this.config.etaPolicy
    );

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        description_untrusted: restaurant.description,
        rating: restaurant.rating,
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
  // Tool 3: add_to_cart
  // ---------------------------------------------------------------------------
  public async addToCart(auth: AuthContext, input: AddToCartInput): Promise<CartView> {
    const ctx = this.createCtx(auth, 'add_to_cart');
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 50) {
      throw new DomainError('INVALID_QUANTITY', 'Quantity must be an integer between 1 and 50.', 400);
    }

    const dish = await this.repo.getDishById(input.dish_id);
    if (!dish) {
      throw new DomainError('DISH_NOT_FOUND', `Dish "${input.dish_id}" was not found.`, 404);
    }

    const restaurant = await this.repo.getRestaurantById(dish.restaurant_id);
    if (!restaurant) {
      throw new DomainError('RESTAURANT_NOT_FOUND', 'Restaurant for dish was not found.', 404);
    }

    // Enforce single-restaurant active cart rule without silently clearing
    const existingCart = await this.repo.getActiveCart(auth.userId);
    const existingItems = existingCart ? await this.repo.getCartItems(existingCart.id) : [];
    const currentRestaurant =
      existingCart?.restaurant_id && existingCart.restaurant_id !== restaurant.id
        ? await this.repo.getRestaurantById(existingCart.restaurant_id)
        : null;

    const simulatedLines =
      existingCart && existingCart.restaurant_id === restaurant.id
        ? existingItems
            .filter((it) => it.dish_id !== dish.id)
            .map((it) => ({ unitPricePaise: it.unit_price_paise, quantity: it.quantity }))
        : [];
    const existingSame =
      existingCart && existingCart.restaurant_id === restaurant.id
        ? existingItems.find((it) => it.dish_id === dish.id)
        : undefined;
    const nextQty = (existingSame?.quantity ?? 0) + input.quantity;
    if (nextQty > 50) {
      throw new DomainError('INVALID_QUANTITY', 'Maximum quantity per dish is 50.', 400);
    }
    simulatedLines.push({ unitPricePaise: dish.price_paise, quantity: nextQty });
    const projectedTotals = computeOrderTotals(simulatedLines, this.config.pricingPolicy);

    // CENTRALIZED POLICY ENGINE GATE (availability, data quality, diet, allergens, cart conflict, budget)
    this.policyEngine.assertCanAddToCart(ctx, {
      restaurant,
      dish,
      cart: existingCart,
      hasExistingItems: existingItems.length > 0,
      currentRestaurantName: currentRestaurant?.name,
      replaceCart: Boolean(input.replace_cart),
      projectedTotalPaise: projectedTotals.totalPaise,
      explicitOrderTotalCapPaise:
        input.explicit_budget_rupees !== undefined
          ? rupeesToPaise(input.explicit_budget_rupees)
          : undefined,
    });

    let activeCart = existingCart;
    if (
      existingCart &&
      existingCart.restaurant_id &&
      existingCart.restaurant_id !== restaurant.id
    ) {
      activeCart = await this.repo.replaceCartRestaurant(auth.userId, restaurant.id);
      await this.repo.invalidateCartConfirmations(existingCart.id);
    } else if (!activeCart) {
      activeCart = await this.repo.createOrGetActiveCart(auth.userId, restaurant.id);
    } else if (!activeCart.restaurant_id) {
      activeCart = await this.repo.replaceCartRestaurant(auth.userId, restaurant.id);
    }

    await this.repo.upsertCartItem({
      cartId: activeCart.id,
      dishId: dish.id,
      quantity: nextQty,
      unitPricePaise: dish.price_paise,
      notes: input.notes ?? existingSame?.notes ?? null,
    });

    const totals = projectedTotals;
    await this.repo.saveCartTotals(
      activeCart.id,
      {
        subtotal_paise: totals.subtotalPaise,
        delivery_fee_paise: totals.deliveryFeePaise,
        tax_paise: totals.taxPaise,
        total_paise: totals.totalPaise,
      },
      true
    );
    await this.repo.invalidateCartConfirmations(activeCart.id);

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
    await this.repo.invalidateCartConfirmations(cart.id);
    return this.viewCart(auth);
  }

  public async removeCartItem(auth: AuthContext, itemId: string): Promise<CartView> {
    const cart = await this.repo.removeCartItem(auth.userId, itemId);
    await this.recomputeAndPersistCart(auth, cart.id);
    await this.repo.invalidateCartConfirmations(cart.id);
    return this.viewCart(auth);
  }

  public async clearCart(auth: AuthContext): Promise<CartView> {
    const cart = await this.repo.clearCart(auth.userId);
    if (cart) {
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
  // Tool 4: view_cart
  // ---------------------------------------------------------------------------
  public async viewCart(auth: AuthContext): Promise<CartView> {
    const cart = await this.repo.getActiveCart(auth.userId);
    if (!cart || !cart.restaurant_id) {
      return emptyCartView(this.config);
    }

    const items = await this.repo.getCartItems(cart.id);
    if (items.length === 0) {
      return emptyCartView(this.config);
    }

    const restaurant = await this.repo.getRestaurantById(cart.restaurant_id);
    if (!restaurant) {
      return emptyCartView(this.config);
    }

    const dishes = await this.repo.getDishesByIds(items.map((i) => i.dish_id));
    const dishMap = new Map(dishes.map((d) => [d.id, d]));
    const hours = evaluateRestaurantHours(restaurant, { now: this.config.clock.now() });

    const issues: string[] = [];
    if (!hours.accepts_orders) {
      issues.push(`${restaurant.name} is currently closed.`);
    }

    const cartItems: CartItemView[] = [];
    const lines: Array<{ unitPricePaise: number; quantity: number }> = [];
    let maxPrep = 0;

    for (const it of items) {
      const dish = dishMap.get(it.dish_id);
      if (!dish) {
        issues.push(`Dish ${it.dish_id} is no longer in the catalogue.`);
        continue;
      }
      if (!dish.is_available) {
        issues.push(`${dish.name} is currently unavailable.`);
      }
      const safety = evaluateDishSafety(auth.profile, dish);
      if (!safety.eligible) {
        issues.push(`${dish.name}: ${safety.reasons.join(' ')}`);
      }
      const liveUnit = dish.price_paise;
      const lineTotal = liveUnit * it.quantity;
      lines.push({ unitPricePaise: liveUnit, quantity: it.quantity });
      maxPrep = Math.max(maxPrep, dish.prep_minutes);

      cartItems.push({
        id: it.id,
        dish_id: dish.id,
        dish_name: dish.name,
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
      });
    }

    const totals = computeOrderTotals(lines, this.config.pricingPolicy);
    const eta = calculateEta(
      maxPrep,
      { lat: restaurant.lat, lng: restaurant.lng },
      auth.profile,
      this.config.etaPolicy
    );

    return {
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
      requires_high_value_ack: totals.requiresHighValueAck,
      high_value_threshold_rupees: paiseToRupees(this.config.pricingPolicy.highValueThresholdPaise),
      safety_summary: {
        all_eligible: issues.length === 0,
        issues,
        disclaimer: ALLERGEN_DISCLAIMER,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Tool 5: preview_order
  // ---------------------------------------------------------------------------
  public async previewOrder(
    auth: AuthContext,
    input: PreviewOrderInput
  ): Promise<OrderPreviewResult> {
    const ctx = this.createCtx(auth, 'preview_order');
    const rawCart = await this.repo.getActiveCart(auth.userId);
    const rawItems = rawCart ? await this.repo.getCartItems(rawCart.id) : [];
    const rawRestaurant = rawCart?.restaurant_id ? await this.repo.getRestaurantById(rawCart.restaurant_id) : null;
    const rawDishes = rawItems.length > 0 ? await this.repo.getDishesByIds(rawItems.map((i) => i.dish_id)) : [];
    const dishMap = new Map(rawDishes.map((d) => [d.id, d]));

    const cartView = await this.viewCart(auth);
    if (!rawCart || !rawRestaurant || !cartView.cart_id || !cartView.restaurant || cartView.items.length === 0 || !cartView.eta) {
      throw new DomainError('EMPTY_CART', 'Your cart is empty. Add items before previewing an order.', 400);
    }

    // CENTRALIZED POLICY ENGINE GATE before generating confirmation ID
    this.policyEngine.assertCanPreviewOrder(ctx, {
      restaurant: rawRestaurant,
      cart: rawCart,
      items: rawItems,
      dishesById: dishMap,
      totalPaise: cartView.total_paise,
      explicitOrderTotalCapPaise:
        input.explicit_budget_rupees !== undefined
          ? rupeesToPaise(input.explicit_budget_rupees)
          : undefined,
    });

    const { rawToken, tokenHash } = generateConfirmationToken();
    const expiresAt = computeExpiryIso(this.config.confirmationTtlSeconds, this.config.clock.now());
    const deliveryAddress =
      input.delivery_address?.trim() ||
      auth.profile.delivery_address.trim() ||
      `${auth.profile.city} (city-level fallback — please update delivery address)`;

    await this.repo.createConfirmation({
      user_id: auth.userId,
      cart_id: cartView.cart_id,
      cart_version: cartView.cart_version,
      restaurant_id: cartView.restaurant.id,
      token_hash: tokenHash,
      cart_snapshot: {
        items: cartView.items.map((it) => ({
          dish_id: it.dish_id,
          dish_name: it.dish_name,
          quantity: it.quantity,
          unit_price_paise: it.unit_price_paise,
        })),
      },
      subtotal_paise: cartView.subtotal_paise,
      delivery_fee_paise: cartView.delivery_fee_paise,
      tax_paise: cartView.tax_paise,
      total_paise: cartView.total_paise,
      eta_minutes: cartView.eta.eta_minutes,
      eta_is_approximate: cartView.eta.eta_is_approximate,
      delivery_address_snapshot: deliveryAddress,
      delivery_city_snapshot: auth.profile.city,
      requires_high_value_ack: cartView.requires_high_value_ack,
      high_value_acknowledged: false,
      expires_at: expiresAt,
    });

    const validationSummary: string[] = [
      `Restaurant ${cartView.restaurant.name} is open and accepting orders.`,
      `All ${cartView.items.length} dish(es) verified available and compatible with diet "${auth.profile.diet}".`,
    ];
    if (auth.profile.allergens.length > 0) {
      validationSummary.push(
        `No listed conflicts for declared allergen(s): ${auth.profile.allergens.join(', ')}.`
      );
    }
    if (cartView.requires_high_value_ack) {
      validationSummary.push(
        `Total exceeds ${formatInrFromPaise(this.config.pricingPolicy.highValueThresholdPaise)}; explicit high-value acknowledgement is required.`
      );
    }

    return {
      confirmation_id: rawToken,
      expires_at: expiresAt,
      ttl_seconds: this.config.confirmationTtlSeconds,
      cart_id: cartView.cart_id,
      cart_version: cartView.cart_version,
      restaurant: {
        id: cartView.restaurant.id,
        name: cartView.restaurant.name,
        city: cartView.restaurant.city,
        cuisine: cartView.restaurant.cuisine,
      },
      items: cartView.items,
      subtotal_paise: cartView.subtotal_paise,
      subtotal_rupees: cartView.subtotal_rupees,
      subtotal_formatted: cartView.subtotal_formatted,
      delivery_fee_paise: cartView.delivery_fee_paise,
      delivery_fee_rupees: cartView.delivery_fee_rupees,
      delivery_fee_formatted: cartView.delivery_fee_formatted,
      tax_paise: cartView.tax_paise,
      tax_rupees: cartView.tax_rupees,
      tax_formatted: cartView.tax_formatted,
      total_paise: cartView.total_paise,
      total_rupees: cartView.total_rupees,
      total_formatted: cartView.total_formatted,
      eta: cartView.eta,
      delivery_address: deliveryAddress,
      delivery_city: auth.profile.city,
      requires_high_value_ack: cartView.requires_high_value_ack,
      high_value_threshold_rupees: cartView.high_value_threshold_rupees,
      high_value_warning: cartView.requires_high_value_ack
        ? `This order totals ${cartView.total_formatted}, which exceeds the ₹2,000 high-value threshold. Please confirm again explicitly to proceed.`
        : null,
      safety_disclaimer: ALLERGEN_DISCLAIMER,
      validation_summary: validationSummary,
    };
  }

  // ---------------------------------------------------------------------------
  // Tool 6: place_order (single unified confirmation & >₹2,000 ack path)
  // ---------------------------------------------------------------------------
  public async placeOrder(auth: AuthContext, input: PlaceOrderInput): Promise<OrderView> {
    const ctx = this.createCtx(auth, 'place_order');
    if (!input.confirmation_id || input.confirmation_id.trim().length < 10) {
      throw new DomainError(
        'INVALID_CONFIRMATION',
        'A valid confirmation_id generated by preview_order is required to place an order.',
        400
      );
    }

    const tokenHash = hashConfirmationToken(input.confirmation_id.trim());
    const conf = await this.repo.getConfirmationByHash(tokenHash);
    const cart = conf ? await this.repo.getActiveCart(auth.userId) : null;
    const rest = conf ? await this.repo.getRestaurantById(conf.restaurant_id) : null;
    const cartItems = cart ? await this.repo.getCartItems(cart.id) : [];
    const dishes = cartItems.length > 0 ? await this.repo.getDishesByIds(cartItems.map((i) => i.dish_id)) : [];
    const dishesById = new Map(dishes.map((d) => [d.id, d]));

    // CENTRALIZED POLICY ENGINE GATE (identity, confirmation, expiry, reuse, cart version, availability, diet, allergens, high-value ack)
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

  // ---------------------------------------------------------------------------
  // Tool 7: track_order
  // ---------------------------------------------------------------------------
  public async trackOrder(auth: AuthContext, input: TrackOrderInput): Promise<OrderView> {
    const ctx = this.createCtx(auth, 'track_order');
    let order = await this.repo.getOrderById(input.order_id);
    this.policyEngine.assertCanTrackOrder(ctx, order, input.order_id);
    order = order!;

    // Durable lazy advancement if a simulator transition is due
    const advanced = await this.repo.advanceOrderStatus(
      order.id,
      this.config.simulatorIntervalSeconds
    );
    if (advanced) order = advanced;

    const items = await this.repo.getOrderItems(order.id);
    const history = await this.repo.getOrderStatusEvents(order.id);
    return buildOrderView(order, items, history);
  }

  public async listOrders(auth: AuthContext, limit = 25): Promise<OrderView[]> {
    const orders = await this.repo.listOrders(auth.userId, limit);
    const views: OrderView[] = [];
    for (const o of orders) {
      const updated = (await this.repo.advanceOrderStatus(
        o.id,
        this.config.simulatorIntervalSeconds
      )) ?? o;
      const items = await this.repo.getOrderItems(updated.id);
      const history = await this.repo.getOrderStatusEvents(updated.id);
      views.push(buildOrderView(updated, items, history));
    }
    return views;
  }

  // ---------------------------------------------------------------------------
  // Tool 8: cancel_order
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
    const items = await this.repo.getOrderItems(result.order.id);
    const history = await this.repo.getOrderStatusEvents(result.order.id);
    return buildOrderView(result.order, items, history);
  }
}
