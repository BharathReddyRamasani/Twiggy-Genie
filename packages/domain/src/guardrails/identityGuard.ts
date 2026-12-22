import type { PolicyContext } from './policyContext.js';
import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';
import type { PolicyEntityType } from './policyTypes.js';

export function evaluateIdentity(ctx: PolicyContext): PolicyDecision {
  if (!ctx.userId || !ctx.profile || ctx.profile.id !== ctx.userId) {
    return denyDecision({
      policy: 'IDENTITY_POLICY',
      code: 'UNAUTHENTICATED',
      reason: 'A verified authenticated user session and profile are required.',
      entityType: 'user',
      requiredAction: 'AUTHENTICATE',
      now: ctx.now,
    });
  }
  return allowDecision({
    policy: 'IDENTITY_POLICY',
    entityType: 'user',
    entityId: ctx.userId,
    now: ctx.now,
  });
}

export function evaluateOwnership(
  ctx: PolicyContext,
  entityType: PolicyEntityType,
  entityId: string,
  ownerUserId: string | null | undefined
): PolicyDecision {
  const identity = evaluateIdentity(ctx);
  if (!identity.allowed) return identity;

  if (!ownerUserId || ownerUserId !== ctx.userId) {
    return denyDecision({
      policy: 'IDENTITY_POLICY',
      code: 'UNAUTHORIZED_RESOURCE',
      reason: 'You are not authorized to access or modify this resource.',
      entityType,
      entityId,
      requiredAction: 'NONE',
      now: ctx.now,
    });
  }
  return allowDecision({
    policy: 'IDENTITY_POLICY',
    entityType,
    entityId,
    now: ctx.now,
  });
}
