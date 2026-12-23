import type { Dish } from '@twiggy/contracts';
import type { StoredCart, StoredCartItem } from '../repositories.js';
import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';

export function evaluateCartRestaurantMatch(input: {
  cart: StoredCart | null;
  hasExistingItems: boolean;
  requestedRestaurantId: string;
  replaceCart: boolean;
  currentRestaurantName?: string;
  requestedRestaurantName: string;
  now: Date;
}): PolicyDecision {
  if (
    input.cart &&
    input.cart.restaurant_id &&
    input.cart.restaurant_id !== input.requestedRestaurantId &&
    input.hasExistingItems &&
    !input.replaceCart
  ) {
    return denyDecision({
      policy: 'CART_INTEGRITY_POLICY',
      code: 'CART_VERSION_MISMATCH',
      reason: `Your cart already has items from ${input.currentRestaurantName ?? input.cart.restaurant_id}. Keep your current cart, or switch to ${input.requestedRestaurantName}? Your ${input.currentRestaurantName ?? input.cart.restaurant_id} cart will be saved so you can restore it anytime.`,
      entityType: 'cart',
      entityId: input.cart.id,
      requiredAction: 'REPLACE_OR_KEEP_CART',
      retryable: true,
      now: input.now,
      metadata: {
        conflict_type: 'CART_RESTAURANT_CONFLICT',
        current_restaurant_id: input.cart.restaurant_id,
        current_restaurant_name: input.currentRestaurantName ?? input.cart.restaurant_id,
        requested_restaurant_id: input.requestedRestaurantId,
        requested_restaurant_name: input.requestedRestaurantName,
      },
    });
  }

  return allowDecision({
    policy: 'CART_INTEGRITY_POLICY',
    entityType: 'cart',
    entityId: input.cart?.id,
    now: input.now,
  });
}

export function evaluateCartSnapshotIntegrity(input: {
  cart: StoredCart;
  items: StoredCartItem[];
  dishesById: Map<string, Dish>;
  now: Date;
}): PolicyDecision {
  if (input.items.length === 0) {
    return denyDecision({
      policy: 'CART_INTEGRITY_POLICY',
      code: 'INVALID_CONFIRMATION',
      reason: 'Cart is empty. Add items before previewing or placing an order.',
      entityType: 'cart',
      entityId: input.cart.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now: input.now,
    });
  }

  for (const item of input.items) {
    const liveDish = input.dishesById.get(item.dish_id);
    if (!liveDish) {
      return denyDecision({
        policy: 'CART_INTEGRITY_POLICY',
        code: 'DISH_UNAVAILABLE',
        reason: `Dish ${item.dish_id} is no longer in the catalogue.`,
        entityType: 'dish',
        entityId: item.dish_id,
        requiredAction: 'CREATE_NEW_PREVIEW',
        now: input.now,
      });
    }
    if (input.cart.restaurant_id && liveDish.restaurant_id !== input.cart.restaurant_id) {
      return denyDecision({
        policy: 'CART_INTEGRITY_POLICY',
        code: 'CART_VERSION_MISMATCH',
        reason: `Dish ${liveDish.name} does not belong to the active cart restaurant.`,
        entityType: 'cart_item',
        entityId: item.id,
        requiredAction: 'CREATE_NEW_PREVIEW',
        now: input.now,
      });
    }
    if (liveDish.price_paise !== item.unit_price_paise) {
      return denyDecision({
        policy: 'CART_INTEGRITY_POLICY',
        code: 'PRICE_CHANGED',
        reason: `Price changed for ${liveDish.name}. Please preview your order again.`,
        entityType: 'dish',
        entityId: liveDish.id,
        requiredAction: 'CREATE_NEW_PREVIEW',
        now: input.now,
        metadata: {
          previous_price_paise: item.unit_price_paise,
          current_price_paise: liveDish.price_paise,
        },
      });
    }
  }

  return allowDecision({
    policy: 'CART_INTEGRITY_POLICY',
    entityType: 'cart',
    entityId: input.cart.id,
    now: input.now,
  });
}
