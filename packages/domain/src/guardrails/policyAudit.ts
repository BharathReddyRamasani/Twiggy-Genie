import { redactSecrets } from '../security.js';
import type { PolicyContext } from './policyContext.js';
import type { PolicyDecision } from './policyResult.js';
import { POLICY_VERSION, type PolicyAuditEvent } from './policyTypes.js';

export interface PolicyAuditSink {
  record(event: PolicyAuditEvent): void | Promise<void>;
}

/**
 * Safe default in-memory ring-buffer sink (never logs secrets, raw tokens,
 * confirmation IDs, passwords, or private addresses).
 */
export class InMemoryPolicyAuditSink implements PolicyAuditSink {
  private readonly events: PolicyAuditEvent[] = [];
  private readonly maxEvents: number;

  constructor(maxEvents = 1000) {
    this.maxEvents = maxEvents;
  }

  public record(event: PolicyAuditEvent): void {
    this.events.push(event);
    if (this.events.length > this.maxEvents) {
      this.events.shift();
    }
  }

  public getEvents(): ReadonlyArray<PolicyAuditEvent> {
    return [...this.events];
  }

  public clear(): void {
    this.events.length = 0;
  }
}

export function buildPolicyAuditEvent(
  ctx: PolicyContext,
  decision: PolicyDecision,
  extraMetadata: Record<string, unknown> = {}
): PolicyAuditEvent {
  const safeMeta = redactSecrets({
    ...(decision.metadata ?? {}),
    ...extraMetadata,
  }) as Record<string, unknown>;

  return {
    timestamp: decision.evaluated_at,
    trace_id: ctx.traceId,
    user_id: ctx.userId,
    operation: ctx.operation,
    entity_type: decision.entity_type,
    entity_id: decision.entity_id ?? null,
    policy_name: decision.applicable_policy,
    decision: decision.allowed ? 'allow' : 'deny',
    reason_code: decision.reason_code,
    policy_version: POLICY_VERSION,
    metadata: safeMeta,
  };
}
