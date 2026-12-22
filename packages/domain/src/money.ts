export interface PricingPolicy {
  deliveryFeePaise: number;
  freeDeliveryThresholdPaise: number;
  taxRateBps: number; // 500 = 5.00%
  highValueThresholdPaise: number;
}

export const DEFAULT_PRICING_POLICY: PricingPolicy = {
  deliveryFeePaise: 0, // Configurable via DELIVERY_FEE_PAISE (dataset specifies dish prices only)
  freeDeliveryThresholdPaise: 0, // Configurable via FREE_DELIVERY_THRESHOLD_PAISE
  taxRateBps: 0, // Configurable via TAX_RATE_BPS (basis points, e.g. 500 = 5%)
  highValueThresholdPaise: 200000, // ₹2,000 challenge threshold
};

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees) || rupees < 0) {
    throw new Error(`Invalid rupee amount: ${rupees}`);
  }
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  return Math.round(paise) / 100;
}

export function formatInrFromPaise(paise: number): string {
  const isNegative = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const whole = Math.floor(abs / 100);
  const rem = abs % 100;
  const formattedWhole = whole.toLocaleString('en-IN');
  const sign = isNegative ? '-' : '';
  if (rem === 0) {
    return `${sign}₹${formattedWhole}`;
  }
  return `${sign}₹${formattedWhole}.${String(rem).padStart(2, '0')}`;
}

export interface ComputedTotals {
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  requiresHighValueAck: boolean;
}

export function computeOrderTotals(
  lines: ReadonlyArray<{ unitPricePaise: number; quantity: number }>,
  policy: PricingPolicy = DEFAULT_PRICING_POLICY
): ComputedTotals {
  let subtotalPaise = 0;
  for (const line of lines) {
    if (!Number.isInteger(line.unitPricePaise) || line.unitPricePaise < 0) {
      throw new Error(`Invalid unit price paise: ${line.unitPricePaise}`);
    }
    if (!Number.isInteger(line.quantity) || line.quantity < 0) {
      throw new Error(`Invalid quantity: ${line.quantity}`);
    }
    subtotalPaise += line.unitPricePaise * line.quantity;
  }

  if (subtotalPaise === 0) {
    return {
      subtotalPaise: 0,
      deliveryFeePaise: 0,
      taxPaise: 0,
      totalPaise: 0,
      requiresHighValueAck: false,
    };
  }

  const deliveryFeePaise =
    policy.freeDeliveryThresholdPaise > 0 && subtotalPaise >= policy.freeDeliveryThresholdPaise
      ? 0
      : policy.deliveryFeePaise;

  // Tax applied on subtotal, rounded to nearest integer paise (integer arithmetic)
  const taxPaise = Math.round((subtotalPaise * policy.taxRateBps) / 10000);
  const totalPaise = subtotalPaise + deliveryFeePaise + taxPaise;

  return {
    subtotalPaise,
    deliveryFeePaise,
    taxPaise,
    totalPaise,
    requiresHighValueAck: totalPaise > policy.highValueThresholdPaise,
  };
}
