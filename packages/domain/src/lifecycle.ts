import { ACTIVE_ORDER_LIFECYCLE, type OrderGroupStatus, type OrderStatus } from '@twiggy/contracts';

const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set(['PLACED', 'ACCEPTED']);

export function getNextOrderStatus(current: OrderStatus): OrderStatus | null {
  const idx = ACTIVE_ORDER_LIFECYCLE.indexOf(current as (typeof ACTIVE_ORDER_LIFECYCLE)[number]);
  if (idx === -1 || idx >= ACTIVE_ORDER_LIFECYCLE.length - 1) {
    return null;
  }
  return ACTIVE_ORDER_LIFECYCLE[idx + 1] ?? null;
}

export function isValidForwardTransition(from: OrderStatus, to: OrderStatus): boolean {
  if (to === 'CANCELLED') {
    return CANCELLABLE_STATUSES.has(from);
  }
  return getNextOrderStatus(from) === to;
}

export function isOrderCancellable(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.has(status);
}

/**
 * Deterministic aggregate parent checkout status derived from independent child restaurant orders.
 */
export function computeOrderGroupStatus(childStatuses: ReadonlyArray<OrderStatus>): OrderGroupStatus {
  if (childStatuses.length === 0) return 'PLACED';
  const total = childStatuses.length;
  const count = (s: OrderStatus) => childStatuses.filter((x) => x === s).length;

  const cancelled = count('CANCELLED');
  if (cancelled === total) return 'CANCELLED';

  const activeTotal = total - cancelled;
  const delivered = count('DELIVERED');
  const outForDelivery = count('OUT_FOR_DELIVERY');
  const preparing = count('PREPARING');
  const accepted = count('ACCEPTED');

  if (cancelled > 0) {
    if (delivered === activeTotal) return 'PARTIALLY_DELIVERED';
    return 'PARTIALLY_CANCELLED';
  }
  if (delivered === total) return 'DELIVERED';
  if (delivered > 0) return 'PARTIALLY_DELIVERED';
  if (outForDelivery === total) return 'OUT_FOR_DELIVERY';
  if (outForDelivery > 0) return 'PARTIALLY_OUT_FOR_DELIVERY';
  if (preparing === total) return 'PREPARING';
  if (preparing > 0) return 'PARTIALLY_PREPARING';
  if (accepted === total) return 'ACCEPTED';
  if (accepted > 0) return 'PARTIALLY_ACCEPTED';
  return 'PLACED';
}
