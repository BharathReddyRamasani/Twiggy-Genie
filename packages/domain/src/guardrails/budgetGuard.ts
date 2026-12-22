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

export function evaluateOrderTotalBudget(input: {
  cartId?: string;
  totalPaise: number;
  explicitOrderTotalCapPaise?: number | null;
  profileDefaultBudgetPaise?: number | null;
  profileBudgetOverrideConfirmed?: boolean;
  now: Date;
}): PolicyDecision {
  // 1. Explicit per-request order-total budget is always hard-enforced
  if (
    input.explicitOrderTotalCapPaise !== null &&
    input.explicitOrderTotalCapPaise !== undefined &&
    input.totalPaise > input.explicitOrderTotalCapPaise
  ) {
    return denyDecision({
      policy: 'BUDGET_POLICY',
      code: 'BUDGET_LIMIT_EXCEEDED',
      reason: `Order total ${formatInrFromPaise(input.totalPaise)} exceeds your explicit budget cap of ${formatInrFromPaise(input.explicitOrderTotalCapPaise)}.`,
      entityType: 'cart',
      entityId: input.cartId,
      requiredAction: 'ADJUST_BUDGET_OR_CART',
      now: input.now,
      metadata: {
        total_paise: input.totalPaise,
        budget_cap_paise: input.explicitOrderTotalCapPaise,
        scope: 'explicit_order_total',
      },
    });
  }

  // 2. Profile default budget requires explicit consent when no explicit cap overrides it
  if (
    (input.explicitOrderTotalCapPaise === null || input.explicitOrderTotalCapPaise === undefined) &&
    input.profileDefaultBudgetPaise !== null &&
    input.profileDefaultBudgetPaise !== undefined &&
    input.totalPaise > input.profileDefaultBudgetPaise &&
    !input.profileBudgetOverrideConfirmed
  ) {
    return denyDecision({
      policy: 'BUDGET_POLICY',
      code: 'BUDGET_LIMIT_EXCEEDED',
      reason: `Order total ${formatInrFromPaise(input.totalPaise)} exceeds your saved default budget of ${formatInrFromPaise(input.profileDefaultBudgetPaise)}.`,
      entityType: 'cart',
      entityId: input.cartId,
      requiredAction: 'ADJUST_BUDGET_OR_CART',
      retryable: true,
      now: input.now,
      metadata: {
        total_paise: input.totalPaise,
        profile_default_budget_paise: input.profileDefaultBudgetPaise,
        scope: 'profile_default_budget',
      },
    });
  }

  return allowDecision({
    policy: 'BUDGET_POLICY',
    entityType: 'cart',
    entityId: input.cartId,
    now: input.now,
    metadata: { total_paise: input.totalPaise },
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
