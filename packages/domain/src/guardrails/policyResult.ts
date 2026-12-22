import {
  POLICY_VERSION,
  type PolicyEntityType,
  type PolicyName,
  type PolicyReasonCode,
  type PolicyRequiredAction,
} from './policyTypes.js';

export interface PolicyAllowResult {
  allowed: true;
  reason_code: 'ALLOWED';
  reason: string;
  applicable_policy: PolicyName;
  entity_type: PolicyEntityType;
  entity_id?: string;
  evaluated_at: string;
  policy_version: string;
  metadata?: Record<string, unknown>;
}

export interface PolicyDenyResult {
  allowed: false;
  reason_code: Exclude<PolicyReasonCode, 'ALLOWED'>;
  reason: string;
  applicable_policy: PolicyName;
  entity_type: PolicyEntityType;
  entity_id?: string;
  required_action: PolicyRequiredAction;
  retryable: boolean;
  evaluated_at: string;
  policy_version: string;
  metadata?: Record<string, unknown>;
}

export type PolicyDecision = PolicyAllowResult | PolicyDenyResult;

export function allowDecision(input: {
  policy: PolicyName;
  entityType: PolicyEntityType;
  entityId?: string;
  reason?: string;
  now?: Date;
  metadata?: Record<string, unknown>;
}): PolicyAllowResult {
  return {
    allowed: true,
    reason_code: 'ALLOWED',
    reason: input.reason ?? 'Policy check passed.',
    applicable_policy: input.policy,
    entity_type: input.entityType,
    entity_id: input.entityId,
    evaluated_at: (input.now ?? new Date()).toISOString(),
    policy_version: POLICY_VERSION,
    metadata: input.metadata,
  };
}

export function denyDecision(input: {
  policy: PolicyName;
  code: Exclude<PolicyReasonCode, 'ALLOWED'>;
  reason: string;
  entityType: PolicyEntityType;
  entityId?: string;
  requiredAction: PolicyRequiredAction;
  retryable?: boolean;
  now?: Date;
  metadata?: Record<string, unknown>;
}): PolicyDenyResult {
  return {
    allowed: false,
    reason_code: input.code,
    reason: input.reason,
    applicable_policy: input.policy,
    entity_type: input.entityType,
    entity_id: input.entityId,
    required_action: input.requiredAction,
    retryable: input.retryable ?? false,
    evaluated_at: (input.now ?? new Date()).toISOString(),
    policy_version: POLICY_VERSION,
    metadata: input.metadata,
  };
}
