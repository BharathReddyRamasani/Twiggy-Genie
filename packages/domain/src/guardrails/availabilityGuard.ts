import { evaluateRestaurantHours } from '../hours.js';
import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';

export function evaluateRestaurantAvailability(
  restaurant: { id: string; name: string; is_open: boolean; open_hours: string },
  now: Date
): PolicyDecision {
  const hours = evaluateRestaurantHours(restaurant, { now });
  if (!hours.accepts_orders) {
    return denyDecision({
      policy: 'AVAILABILITY_POLICY',
      code: 'RESTAURANT_CLOSED',
      reason:
        hours.status_label === 'unknown'
          ? `${restaurant.name} has invalid or missing operating hours and cannot accept orders.`
          : `${restaurant.name} is currently closed (${restaurant.open_hours} IST) and cannot accept orders.`,
      entityType: 'restaurant',
      entityId: restaurant.id,
      requiredAction: 'WAIT_OR_CHOOSE_OPEN_RESTAURANT',
      now,
      metadata: {
        is_open_flag: hours.is_open_flag,
        is_within_hours: hours.is_within_hours,
        open_hours: restaurant.open_hours,
        timezone: 'Asia/Kolkata',
      },
    });
  }

  return allowDecision({
    policy: 'AVAILABILITY_POLICY',
    entityType: 'restaurant',
    entityId: restaurant.id,
    now,
    metadata: {
      is_open_flag: hours.is_open_flag,
      is_within_hours: hours.is_within_hours,
    },
  });
}

export function evaluateDishAvailability(
  dish: { id: string; name: string; is_available: boolean },
  now: Date
): PolicyDecision {
  if (!dish.is_available) {
    return denyDecision({
      policy: 'AVAILABILITY_POLICY',
      code: 'DISH_UNAVAILABLE',
      reason: `"${dish.name}" is currently unavailable.`,
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
    });
  }
  return allowDecision({
    policy: 'AVAILABILITY_POLICY',
    entityType: 'dish',
    entityId: dish.id,
    now,
  });
}
