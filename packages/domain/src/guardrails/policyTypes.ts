export const POLICY_VERSION = '2026-12-21.v1';

export type PolicyName =
  | 'IDENTITY_POLICY'
  | 'DATA_QUALITY_POLICY'
  | 'DIETARY_POLICY'
  | 'ALLERGEN_POLICY'
  | 'BUDGET_POLICY'
  | 'HIGH_VALUE_POLICY'
  | 'AVAILABILITY_POLICY'
  | 'CONFIRMATION_POLICY'
  | 'CART_INTEGRITY_POLICY'
  | 'ORDER_AUTHORIZATION_POLICY'
  | 'PROMPT_INJECTION_POLICY';

export type PolicyReasonCode =
  | 'ALLOWED'
  | 'UNAUTHENTICATED'
  | 'UNAUTHORIZED_RESOURCE'
  | 'DIETARY_RESTRICTION_VIOLATION'
  | 'ALLERGEN_CONFLICT'
  | 'ALLERGEN_DATA_UNKNOWN'
  | 'UNSUPPORTED_ALLERGEN'
  | 'BUDGET_LIMIT_EXCEEDED'
  | 'BUDGET_OVERRIDE_REQUIRED'
  | 'BUDGET_AUTHORIZATION_INVALID'
  | 'BUDGET_AUTHORIZATION_EXPIRED'
  | 'HIGH_VALUE_ACK_REQUIRED'
  | 'RESTAURANT_CLOSED'
  | 'DISH_UNAVAILABLE'
  | 'INVALID_CONFIRMATION'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_ALREADY_USED'
  | 'CART_VERSION_MISMATCH'
  | 'PRICE_CHANGED'
  | 'PROMPT_INJECTION_IGNORED'
  | 'INVALID_ORDER_STATE'
  | 'DUPLICATE_OPERATION';

export type PolicyEntityType =
  | 'user'
  | 'profile'
  | 'restaurant'
  | 'dish'
  | 'cart'
  | 'cart_item'
  | 'confirmation'
  | 'order'
  | 'catalogue_text';

export type PolicyRequiredAction =
  | 'AUTHENTICATE'
  | 'SELECT_ALTERNATIVE'
  | 'UPDATE_PROFILE'
  | 'ADJUST_BUDGET_OR_CART'
  | 'AUTHORIZE_ONE_TIME_BUDGET'
  | 'CONFIRM_HIGH_VALUE'
  | 'CREATE_NEW_PREVIEW'
  | 'WAIT_OR_CHOOSE_OPEN_RESTAURANT'
  | 'REPLACE_OR_KEEP_CART'
  | 'REVIEW_CONSTRAINTS'
  | 'IGNORE_UNTRUSTED_DATA'
  | 'NONE';

export interface PolicyAuditEvent {
  timestamp: string;
  trace_id: string;
  user_id: string | null;
  operation: string;
  entity_type: PolicyEntityType;
  entity_id: string | null;
  policy_name: PolicyName;
  decision: 'allow' | 'deny';
  reason_code: PolicyReasonCode;
  policy_version: string;
  metadata: Record<string, unknown>;
}
