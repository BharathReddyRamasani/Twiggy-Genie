import { isOrderCancellable } from '../lifecycle.js';
import type { StoredOrder } from '../repositories.js';
import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';

export function evaluateOrderAccess(
  userId: string,
  order: StoredOrder | null,
  orderId: string,
  now: Date
): PolicyDecision {
  if (!order) {
    return denyDecision({
      policy: 'ORDER_AUTHORIZATION_POLICY',
      code: 'UNAUTHORIZED_RESOURCE',
      reason: `Order "${orderId}" was not found or is inaccessible.`,
      entityType: 'order',
      entityId: orderId,
      requiredAction: 'NONE',
      now,
    });
  }
  if (order.user_id !== userId) {
    return denyDecision({
      policy: 'ORDER_AUTHORIZATION_POLICY',
      code: 'UNAUTHORIZED_RESOURCE',
      reason: 'You do not have permission to access this order.',
      entityType: 'order',
      entityId: order.id,
      requiredAction: 'NONE',
      now,
    });
  }
  return allowDecision({
    policy: 'ORDER_AUTHORIZATION_POLICY',
    entityType: 'order',
    entityId: order.id,
    now,
  });
}

export function evaluateOrderCancellation(
  userId: string,
  order: StoredOrder | null,
  orderId: string,
  now: Date
): PolicyDecision {
  const access = evaluateOrderAccess(userId, order, orderId, now);
  if (!access.allowed || !order) return access;

  if (order.status === 'CANCELLED') {
    return denyDecision({
      policy: 'ORDER_AUTHORIZATION_POLICY',
      code: 'DUPLICATE_OPERATION',
      reason: 'Order is already cancelled.',
      entityType: 'order',
      entityId: order.id,
      requiredAction: 'NONE',
      now,
    });
  }

  if (!isOrderCancellable(order.status)) {
    return denyDecision({
      policy: 'ORDER_AUTHORIZATION_POLICY',
      code: 'INVALID_ORDER_STATE',
      reason: `Order cannot be cancelled while in status ${order.status}.`,
      entityType: 'order',
      entityId: order.id,
      requiredAction: 'NONE',
      now,
      metadata: { current_status: order.status },
    });
  }

  return allowDecision({
    policy: 'ORDER_AUTHORIZATION_POLICY',
    entityType: 'order',
    entityId: order.id,
    now,
  });
}
