import { formatInrFromPaise } from '../money.js';
import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';

export const HIGH_VALUE_THRESHOLD_PAISE = 200000; // ₹2,000 exact does NOT cross; ₹2,000.01 DOES

export function evaluateDishPriceBudget(
  dishId: string,
  unitPricePaise: number,
  maxDishPricePaise: number | null | undefined,
  now: Date
): PolicyDecision {
  if (maxDishPricePaise === null || maxDishPricePaise === undefined) {
    return allowDecision({ policy: 'BUDGET_POLICY', entityType: 'dish', entityId: dishId, now });
  }
  if (unitPricePaise > maxDishPricePaise) {
    return denyDecision({
      policy: 'BUDGET_POLICY',
      code: 'BUDGET_LIMIT_EXCEEDED',
      reason: `Dish price ${formatInrFromPaise(unitPricePaise)} exceeds your maximum dish price of ${formatInrFromPaise(maxDishPricePaise)}.`,
      entityType: 'dish',
      entityId: dishId,
      requiredAction: 'ADJUST_BUDGET_OR_CART',
      now,
      metadata: { unit_price_paise: unitPricePaise, max_dish_price_paise: maxDishPricePaise },
    });
  }
  return allowDecision({ policy: 'BUDGET_POLICY', entityType: 'dish', entityId: dishId, now });
}

export interface EffectiveBudgetPolicy {
  savedDefaultPaise: number | null;
  authorizedOneTimePaise: number | null;
  explicitLowerCapPaise: number | null;
  effectiveCapPaise: number | null;
  source: 'none' | 'profile_default' | 'one_time_authorization' | 'explicit_lower_cap';
}

/**
 * Single authoritative budget precedence resolver (integer paise):
 * 1. A valid, server-issued checkout-scoped one-time authorization may raise the saved default for THIS checkout only.
 * 2. A bare LLM/request explicit cap can NEVER raise the saved default — only tighten it (stricter lower cap).
 * 3. Without a valid authorization, the saved profile default applies.
 */
export function resolveEffectiveBudgetPolicy(input: {
  profileDefaultBudgetPaise?: number | null;
  authorizedOneTimeBudgetPaise?: number | null;
  explicitOrderTotalCapPaise?: number | null;
}): EffectiveBudgetPolicy {
  const savedDefaultPaise =
    input.profileDefaultBudgetPaise !== null && input.profileDefaultBudgetPaise !== undefined
      ? input.profileDefaultBudgetPaise
      : null;

  const authorizedOneTimePaise =
    input.authorizedOneTimeBudgetPaise !== null && input.authorizedOneTimeBudgetPaise !== undefined
      ? input.authorizedOneTimeBudgetPaise
      : null;

  const explicitCap =
    input.explicitOrderTotalCapPaise !== null && input.explicitOrderTotalCapPaise !== undefined
      ? input.explicitOrderTotalCapPaise
      : null;

  // Base ceiling: valid server-issued one-time authorization OR saved profile default (never bare explicitCap!)
  let baseCap: number | null = authorizedOneTimePaise ?? savedDefaultPaise;
  let source: EffectiveBudgetPolicy['source'] =
    authorizedOneTimePaise !== null
      ? 'one_time_authorization'
      : savedDefaultPaise !== null
        ? 'profile_default'
        : 'none';

  // An explicit per-request cap may ONLY tighten the effective ceiling (never bypass savedDefault/authorization)
  let explicitLowerCapPaise: number | null = null;
  if (explicitCap !== null && (baseCap === null || explicitCap <= baseCap)) {
    explicitLowerCapPaise = explicitCap;
    if (baseCap === null || explicitCap < baseCap) {
      baseCap = explicitCap;
      source = 'explicit_lower_cap';
    }
  }

  return {
    savedDefaultPaise,
    authorizedOneTimePaise,
    explicitLowerCapPaise,
    effectiveCapPaise: baseCap,
    source,
  };
}

export function evaluateOrderTotalBudget(input: {
  cartId?: string;
  totalPaise: number;
  explicitOrderTotalCapPaise?: number | null;
  profileDefaultBudgetPaise?: number | null;
  authorizedOneTimeBudgetPaise?: number | null;
  /**
   * When true (checkout preview/placement), exceeding saved default without a trusted
   * one-time authorization returns BUDGET_OVERRIDE_REQUIRED.
   * When false (add_to_cart), exceeding an explicit lower cap blocks while saved default is warned upstream.
   */
  requireAuthorizationForDefault?: boolean;
  now: Date;
}): PolicyDecision {
  const effective = resolveEffectiveBudgetPolicy({
    profileDefaultBudgetPaise: input.profileDefaultBudgetPaise,
    authorizedOneTimeBudgetPaise: input.authorizedOneTimeBudgetPaise,
    explicitOrderTotalCapPaise: input.explicitOrderTotalCapPaise,
  });

  // 1. Stricter explicit per-request cap (e.g. "under ₹300" / "keep total under ₹700") is always hard-enforced
  if (effective.explicitLowerCapPaise !== null && input.totalPaise > effective.explicitLowerCapPaise) {
    return denyDecision({
      policy: 'BUDGET_POLICY',
      code: 'BUDGET_LIMIT_EXCEEDED',
      reason: `Order total ${formatInrFromPaise(input.totalPaise)} exceeds your explicit budget cap of ${formatInrFromPaise(effective.explicitLowerCapPaise)}.`,
      entityType: 'cart',
      entityId: input.cartId,
      requiredAction: 'ADJUST_BUDGET_OR_CART',
      now: input.now,
      metadata: {
        total_paise: input.totalPaise,
        budget_cap_paise: effective.explicitLowerCapPaise,
        scope: 'explicit_order_total',
      },
    });
  }

  // 2. Authorized one-time ceiling check (never allow total > authorized amount)
  if (effective.authorizedOneTimePaise !== null && input.totalPaise > effective.authorizedOneTimePaise) {
    return denyDecision({
      policy: 'BUDGET_POLICY',
      code: 'BUDGET_OVERRIDE_REQUIRED',
      reason: `Combined checkout total ${formatInrFromPaise(input.totalPaise)} exceeds your authorized one-time budget of ${formatInrFromPaise(effective.authorizedOneTimePaise)}.`,
      entityType: 'cart',
      entityId: input.cartId,
      requiredAction: 'AUTHORIZE_ONE_TIME_BUDGET',
      retryable: true,
      now: input.now,
      metadata: {
        total_paise: input.totalPaise,
        authorized_budget_paise: effective.authorizedOneTimePaise,
        saved_budget_paise: effective.savedDefaultPaise,
        scope: 'one_time_authorization',
      },
    });
  }

  // 3. Saved profile default budget (enforced at preview & placement; bare explicit_budget_rupees > default CANNOT bypass!)
  if (
    effective.authorizedOneTimePaise === null &&
    effective.savedDefaultPaise !== null &&
    input.totalPaise > effective.savedDefaultPaise &&
    input.requireAuthorizationForDefault !== false
  ) {
    const excess = input.totalPaise - effective.savedDefaultPaise;
    return denyDecision({
      policy: 'BUDGET_POLICY',
      code: 'BUDGET_OVERRIDE_REQUIRED',
      reason: `Your checkout total is ${formatInrFromPaise(input.totalPaise)}, which exceeds your usual budget of ${formatInrFromPaise(effective.savedDefaultPaise)} by ${formatInrFromPaise(excess)}. Would you like to modify your cart, or authorize ${formatInrFromPaise(input.totalPaise)} for this order only?`,
      entityType: 'cart',
      entityId: input.cartId,
      requiredAction: 'AUTHORIZE_ONE_TIME_BUDGET',
      retryable: true,
      now: input.now,
      metadata: {
        total_paise: input.totalPaise,
        saved_budget_paise: effective.savedDefaultPaise,
        excess_paise: excess,
        scope: 'profile_default_budget',
      },
    });
  }

  return allowDecision({
    policy: 'BUDGET_POLICY',
    entityType: 'cart',
    entityId: input.cartId,
    now: input.now,
    metadata: {
      total_paise: input.totalPaise,
      effective_budget_paise: effective.effectiveCapPaise,
      source: effective.source,
    },
  });
}

export function requiresHighValueAck(
  totalPaise: number,
  thresholdPaise: number = HIGH_VALUE_THRESHOLD_PAISE
): boolean {
  // Strictly > ₹2,000 (200000 paise does NOT trigger; 200001 paise DOES)
  return totalPaise > thresholdPaise;
}

export function evaluateHighValueAuthorization(input: {
  confirmationId?: string;
  totalPaise: number;
  thresholdPaise?: number;
  acknowledged: boolean;
  now: Date;
}): PolicyDecision {
  const threshold = input.thresholdPaise ?? HIGH_VALUE_THRESHOLD_PAISE;
  if (!requiresHighValueAck(input.totalPaise, threshold)) {
    return allowDecision({
      policy: 'HIGH_VALUE_POLICY',
      entityType: 'confirmation',
      entityId: input.confirmationId,
      reason: `Order total ${formatInrFromPaise(input.totalPaise)} does not exceed ${formatInrFromPaise(threshold)}.`,
      now: input.now,
    });
  }

  if (!input.acknowledged) {
    return denyDecision({
      policy: 'HIGH_VALUE_POLICY',
      code: 'HIGH_VALUE_ACK_REQUIRED',
      reason: `Order total ${formatInrFromPaise(input.totalPaise)} exceeds ${formatInrFromPaise(threshold)} and requires a second explicit high-value acknowledgement before placing.`,
      entityType: 'confirmation',
      entityId: input.confirmationId,
      requiredAction: 'CONFIRM_HIGH_VALUE',
      retryable: true,
      now: input.now,
      metadata: {
        total_paise: input.totalPaise,
        threshold_paise: threshold,
      },
    });
  }

  return allowDecision({
    policy: 'HIGH_VALUE_POLICY',
    entityType: 'confirmation',
    entityId: input.confirmationId,
    reason: 'Explicit high-value acknowledgement verified.',
    now: input.now,
    metadata: { total_paise: input.totalPaise, threshold_paise: threshold },
  });
}
