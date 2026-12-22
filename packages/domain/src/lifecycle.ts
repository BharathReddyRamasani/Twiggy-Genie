import { ACTIVE_ORDER_LIFECYCLE, type OrderStatus } from '@twiggy/contracts';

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
