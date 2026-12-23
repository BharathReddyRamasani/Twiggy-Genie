import { DomainError } from '../errors.js';
import type { PolicyDenyResult } from './policyResult.js';
import type { PolicyReasonCode } from './policyTypes.js';

export function reasonCodeToHttpStatus(code: PolicyReasonCode): number {
  switch (code) {
    case 'UNAUTHENTICATED':
      return 401;
    case 'UNAUTHORIZED_RESOURCE':
      return 403;
    case 'RESTAURANT_CLOSED':
    case 'DISH_UNAVAILABLE':
    case 'CART_VERSION_MISMATCH':
    case 'PRICE_CHANGED':
    case 'CONFIRMATION_EXPIRED':
    case 'CONFIRMATION_ALREADY_USED':
    case 'HIGH_VALUE_ACK_REQUIRED':
    case 'INVALID_ORDER_STATE':
    case 'DUPLICATE_OPERATION':
      return 409;
    case 'DIETARY_RESTRICTION_VIOLATION':
    case 'ALLERGEN_CONFLICT':
    case 'ALLERGEN_DATA_UNKNOWN':
    case 'UNSUPPORTED_ALLERGEN':
    case 'BUDGET_LIMIT_EXCEEDED':
    case 'BUDGET_OVERRIDE_REQUIRED':
      return 422;
    case 'BUDGET_AUTHORIZATION_INVALID':
    case 'BUDGET_AUTHORIZATION_EXPIRED':
      return 409;
    case 'INVALID_CONFIRMATION':
    default:
      return 400;
  }
}

export class PolicyError extends DomainError {
  public readonly decision: PolicyDenyResult;

  constructor(decision: PolicyDenyResult, extraDetails?: Record<string, unknown>) {
    super(decision.reason_code, decision.reason, reasonCodeToHttpStatus(decision.reason_code), {
      ...(decision.metadata ?? {}),
      applicable_policy: decision.applicable_policy,
      required_action: decision.required_action,
      retryable: decision.retryable,
      policy_version: decision.policy_version,
      entity_type: decision.entity_type,
      entity_id: decision.entity_id,
      ...(extraDetails ?? {}),
    });
    this.name = 'PolicyError';
    this.decision = decision;
  }
}
