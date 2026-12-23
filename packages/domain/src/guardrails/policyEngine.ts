import type { Dish, Restaurant } from '@twiggy/contracts';
import type { StoredCart, StoredCartItem, StoredConfirmation, StoredOrder } from '../repositories.js';
import { evaluateAllergenPolicy } from './allergenGuard.js';
import { evaluateDishAvailability, evaluateRestaurantAvailability } from './availabilityGuard.js';
import {
  evaluateDishPriceBudget,
  evaluateHighValueAuthorization,
  evaluateOrderTotalBudget,
} from './budgetGuard.js';
import { evaluateCartRestaurantMatch, evaluateCartSnapshotIntegrity } from './cartIntegrityGuard.js';
import { evaluateConfirmationIntegrity } from './confirmationGuard.js';
import { evaluateDishDataQuality } from './dataQualityGuard.js';
import { evaluateDietaryPolicy } from './dietaryGuard.js';
import { evaluateIdentity, evaluateOwnership } from './identityGuard.js';
import { evaluateOrderAccess, evaluateOrderCancellation } from './orderAuthorizationGuard.js';
import {
  InMemoryPolicyAuditSink,
  buildPolicyAuditEvent,
  type PolicyAuditSink,
} from './policyAudit.js';
import type { PolicyContext } from './policyContext.js';
import { PolicyError } from './policyErrors.js';
import { allowDecision, type PolicyDecision, type PolicyDenyResult } from './policyResult.js';
import { isolateUntrustedCatalogueText } from './promptInjectionGuard.js';

/**
 * Centralized, deterministic Twiggy Safety & Policy Engine.
 * Invoked by CommerceService for REST, MCP, and Genie-driven operations.
 */
export class GuardrailPolicyEngine {
  public readonly auditSink: PolicyAuditSink;

  constructor(auditSink: PolicyAuditSink = new InMemoryPolicyAuditSink()) {
    this.auditSink = auditSink;
  }

  private emit(ctx: PolicyContext, decision: PolicyDecision, extra?: Record<string, unknown>): void {
    const ev = buildPolicyAuditEvent(ctx, decision, extra);
    void this.auditSink.record(ev);
  }

  private enforce(ctx: PolicyContext, decision: PolicyDecision): void {
    this.emit(ctx, decision);
    if (!decision.allowed) {
      throw new PolicyError(decision);
    }
  }

  public checkIdentity(ctx: PolicyContext): PolicyDecision {
    const d = evaluateIdentity(ctx);
    this.emit(ctx, d);
    return d;
  }

  public checkOwnership(
    ctx: PolicyContext,
    entityType: Parameters<typeof evaluateOwnership>[1],
    entityId: string,
    ownerUserId: string | null | undefined
  ): PolicyDecision {
    const d = evaluateOwnership(ctx, entityType, entityId, ownerUserId);
    this.emit(ctx, d);
    return d;
  }

  public evaluateDishSafety(ctx: PolicyContext, dish: Dish): {
    allowed: boolean;
    decisions: PolicyDecision[];
    firstDeny: PolicyDenyResult | null;
  } {
    const profile = ctx.profile;
    if (!profile) {
      const d = evaluateIdentity(ctx) as PolicyDenyResult;
      return { allowed: false, decisions: [d], firstDeny: d };
    }

    const quality = evaluateDishDataQuality(dish, profile.allergens.length > 0, ctx.now);
    const diet = evaluateDietaryPolicy(profile.diet, dish, ctx.now, profile.diet_enforcement_mode ?? 'strict');
    const allergen = evaluateAllergenPolicy(profile.allergens, dish, ctx.now);

    const decisions = [quality, diet, allergen];
    const firstDeny = decisions.find((x): x is PolicyDenyResult => !x.allowed) ?? null;

    return {
      allowed: firstDeny === null,
      decisions,
      firstDeny,
    };
  }

  public assertCanAddToCart(
    ctx: PolicyContext,
    input: {
      restaurant: Restaurant;
      dish: Dish;
      cart: StoredCart | null;
      hasExistingItems: boolean;
      currentRestaurantName?: string;
      replaceCart: boolean;
      projectedTotalPaise: number;
      explicitDishMaxPricePaise?: number;
      explicitOrderTotalCapPaise?: number;
      authorizedOneTimeBudgetPaise?: number | null;
      requireAuthorizationForDefault?: boolean;
    }
  ): void {
    this.enforce(ctx, evaluateIdentity(ctx));
    this.enforce(ctx, evaluateDishAvailability(input.dish, ctx.now));
    this.enforce(ctx, evaluateRestaurantAvailability(input.restaurant, ctx.now));

    const safety = this.evaluateDishSafety(ctx, input.dish);
    for (const d of safety.decisions) {
      this.emit(ctx, d);
      if (!d.allowed) throw new PolicyError(d);
    }

    this.enforce(
      ctx,
      evaluateCartRestaurantMatch({
        cart: input.cart,
        hasExistingItems: input.hasExistingItems,
        requestedRestaurantId: input.restaurant.id,
        replaceCart: input.replaceCart,
        currentRestaurantName: input.currentRestaurantName,
        requestedRestaurantName: input.restaurant.name,
        now: ctx.now,
      })
    );

    if (input.explicitDishMaxPricePaise !== undefined) {
      this.enforce(
        ctx,
        evaluateDishPriceBudget(input.dish.id, input.dish.price_paise, input.explicitDishMaxPricePaise, ctx.now)
      );
    }

    // Enforce explicit lower caps at add_to_cart; allow exceeding saved default during basket construction
    // (CommerceService surfaces a structured budget_warning on CartView and blocks at preview_order/place_order).
    if (input.explicitOrderTotalCapPaise !== undefined) {
      this.enforce(
        ctx,
        evaluateOrderTotalBudget({
          cartId: input.cart?.id,
          totalPaise: input.projectedTotalPaise,
          explicitOrderTotalCapPaise: input.explicitOrderTotalCapPaise,
          profileDefaultBudgetPaise: ctx.profile?.default_budget_paise ?? null,
          authorizedOneTimeBudgetPaise: input.authorizedOneTimeBudgetPaise ?? null,
          requireAuthorizationForDefault: input.requireAuthorizationForDefault ?? false,
          now: ctx.now,
        })
      );
    }
  }

  public assertCanPreviewOrder(
    ctx: PolicyContext,
    input: {
      restaurant: Restaurant;
      cart: StoredCart;
      items: StoredCartItem[];
      dishesById: Map<string, Dish>;
      totalPaise: number;
      explicitOrderTotalCapPaise?: number;
      authorizedOneTimeBudgetPaise?: number | null;
      enforceBudget?: boolean;
    }
  ): void {
    this.enforce(ctx, evaluateIdentity(ctx));
    this.enforce(ctx, evaluateOwnership(ctx, 'cart', input.cart.id, input.cart.user_id));
    this.enforce(ctx, evaluateRestaurantAvailability(input.restaurant, ctx.now));
    this.enforce(
      ctx,
      evaluateCartSnapshotIntegrity({
        cart: input.cart,
        items: input.items,
        dishesById: input.dishesById,
        now: ctx.now,
      })
    );

    for (const item of input.items) {
      const dish = input.dishesById.get(item.dish_id)!;
      this.enforce(ctx, evaluateDishAvailability(dish, ctx.now));
      const safety = this.evaluateDishSafety(ctx, dish);
      for (const d of safety.decisions) {
        this.emit(ctx, d);
        if (!d.allowed) throw new PolicyError(d);
      }
    }

    if (input.enforceBudget !== false) {
      this.enforce(
        ctx,
        evaluateOrderTotalBudget({
          cartId: input.cart.id,
          totalPaise: input.totalPaise,
          explicitOrderTotalCapPaise: input.explicitOrderTotalCapPaise,
          profileDefaultBudgetPaise: ctx.profile?.default_budget_paise ?? null,
          authorizedOneTimeBudgetPaise: input.authorizedOneTimeBudgetPaise ?? null,
          requireAuthorizationForDefault: true,
          now: ctx.now,
        })
      );
    }

    this.emit(
      ctx,
      allowDecision({
        policy: 'CONFIRMATION_POLICY',
        entityType: 'cart',
        entityId: input.cart.id,
        reason: 'Cart passed all pre-confirmation guardrails.',
        now: ctx.now,
      })
    );
  }

  public assertCanPlaceOrder(
    ctx: PolicyContext,
    input: {
      confirmation: StoredConfirmation | null;
      cart: StoredCart | null;
      restaurant: Restaurant | null;
      items: StoredCartItem[];
      dishesById: Map<string, Dish>;
      highValueAcknowledged: boolean;
      aggregateTotalPaise?: number;
      authorizedOneTimeBudgetPaise?: number | null;
    }
  ): void {
    this.enforce(ctx, evaluateIdentity(ctx));
    this.enforce(
      ctx,
      evaluateConfirmationIntegrity({
        userId: ctx.userId!,
        confirmation: input.confirmation,
        cart: input.cart,
        now: ctx.now,
      })
    );

    if (input.restaurant) {
      this.enforce(ctx, evaluateRestaurantAvailability(input.restaurant, ctx.now));
    }

    if (input.cart) {
      this.enforce(
        ctx,
        evaluateCartSnapshotIntegrity({
          cart: input.cart,
          items: input.items,
          dishesById: input.dishesById,
          now: ctx.now,
        })
      );
    }

    for (const item of input.items) {
      const dish = input.dishesById.get(item.dish_id);
      if (dish) {
        this.enforce(ctx, evaluateDishAvailability(dish, ctx.now));
        const safety = this.evaluateDishSafety(ctx, dish);
        for (const d of safety.decisions) {
          this.emit(ctx, d);
          if (!d.allowed) throw new PolicyError(d);
        }
      }
    }

    const totalToCheck = input.aggregateTotalPaise ?? input.confirmation?.total_paise;
    if (totalToCheck !== undefined) {
      this.enforce(
        ctx,
        evaluateOrderTotalBudget({
          cartId: input.cart?.id,
          totalPaise: totalToCheck,
          profileDefaultBudgetPaise: ctx.profile?.default_budget_paise ?? null,
          authorizedOneTimeBudgetPaise: input.authorizedOneTimeBudgetPaise ?? null,
          requireAuthorizationForDefault: true,
          now: ctx.now,
        })
      );
    }

    if (input.confirmation) {
      this.enforce(
        ctx,
        evaluateHighValueAuthorization({
          confirmationId: input.confirmation.id,
          totalPaise: input.confirmation.total_paise,
          thresholdPaise: ctx.pricingPolicy.highValueThresholdPaise,
          acknowledged: input.highValueAcknowledged,
          now: ctx.now,
        })
      );
    }
  }

  public assertCanPlaceOrderGroup(
    ctx: PolicyContext,
    input: {
      groups: Array<{
        cart: StoredCart;
        restaurant: Restaurant;
        items: StoredCartItem[];
        dishesById: Map<string, Dish>;
      }>;
      totalPaise: number;
      authorizedOneTimeBudgetPaise?: number | null;
      highValueAcknowledged: boolean;
      confirmationId: string;
    }
  ): void {
    this.enforce(ctx, evaluateIdentity(ctx));
    for (const g of input.groups) {
      this.enforce(ctx, evaluateOwnership(ctx, 'cart', g.cart.id, g.cart.user_id));
      this.enforce(ctx, evaluateRestaurantAvailability(g.restaurant, ctx.now));
      this.enforce(
        ctx,
        evaluateCartSnapshotIntegrity({
          cart: g.cart,
          items: g.items,
          dishesById: g.dishesById,
          now: ctx.now,
        })
      );
      for (const item of g.items) {
        const dish = g.dishesById.get(item.dish_id);
        if (dish) {
          this.enforce(ctx, evaluateDishAvailability(dish, ctx.now));
          const safety = this.evaluateDishSafety(ctx, dish);
          for (const d of safety.decisions) {
            this.emit(ctx, d);
            if (!d.allowed) throw new PolicyError(d);
          }
        }
      }
    }

    this.enforce(
      ctx,
      evaluateOrderTotalBudget({
        totalPaise: input.totalPaise,
        profileDefaultBudgetPaise: ctx.profile?.default_budget_paise ?? null,
        authorizedOneTimeBudgetPaise: input.authorizedOneTimeBudgetPaise ?? null,
        requireAuthorizationForDefault: true,
        now: ctx.now,
      })
    );

    this.enforce(
      ctx,
      evaluateHighValueAuthorization({
        confirmationId: input.confirmationId,
        totalPaise: input.totalPaise,
        thresholdPaise: ctx.pricingPolicy.highValueThresholdPaise,
        acknowledged: input.highValueAcknowledged,
        now: ctx.now,
      })
    );
  }

  public assertCanTrackOrder(ctx: PolicyContext, order: StoredOrder | null, orderId: string): void {
    this.enforce(ctx, evaluateIdentity(ctx));
    this.enforce(ctx, evaluateOrderAccess(ctx.userId!, order, orderId, ctx.now));
  }

  public assertCanCancelOrder(ctx: PolicyContext, order: StoredOrder | null, orderId: string): void {
    this.enforce(ctx, evaluateIdentity(ctx));
    this.enforce(ctx, evaluateOrderCancellation(ctx.userId!, order, orderId, ctx.now));
  }

  public isolateCatalogueDescription(ctx: PolicyContext, entityId: string, rawText: string) {
    const isolated = isolateUntrustedCatalogueText(entityId, rawText, ctx.now);
    if (isolated.suspicious_instruction_detected) {
      this.emit(ctx, isolated.decision);
    }
    return isolated;
  }
}
