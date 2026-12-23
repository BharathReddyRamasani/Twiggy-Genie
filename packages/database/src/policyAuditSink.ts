import type { SupabaseClient } from '@supabase/supabase-js';
import pg from 'pg';
import {
  redactSecrets,
  type PolicyAuditEvent,
  type PolicyAuditSink,
} from '@twiggy/domain';

export interface PolicyAuditSinkOptions {
  onError?: (err: unknown, event: PolicyAuditEvent) => void;
}

function sanitizeAuditEvent(event: PolicyAuditEvent): PolicyAuditEvent {
  return {
    ...event,
    metadata: redactSecrets(event.metadata ?? {}) as Record<string, unknown>,
  };
}

/**
 * Durable PostgreSQL sink writing sanitized policy decisions to public.policy_audit_events.
 * Non-blocking on failure: logs persistence errors via onError and NEVER throws into
 * commerce flows or alters an allow/deny authorization outcome.
 */
export class PostgresPolicyAuditSink implements PolicyAuditSink {
  private readonly pool: pg.Pool;
  private readonly ownsPool: boolean;
  private readonly onError?: (err: unknown, event: PolicyAuditEvent) => void;

  constructor(poolOrUrl: pg.Pool | string, options: PolicyAuditSinkOptions = {}) {
    if (typeof poolOrUrl === 'string') {
      this.pool = new pg.Pool({ connectionString: poolOrUrl, max: 5 });
      this.ownsPool = true;
    } else {
      this.pool = poolOrUrl;
      this.ownsPool = false;
    }
    this.onError = options.onError;
  }

  public async record(event: PolicyAuditEvent): Promise<void> {
    const safe = sanitizeAuditEvent(event);
    try {
      await this.pool.query(
        `INSERT INTO public.policy_audit_events
           (created_at, trace_id, user_id, operation, entity_type, entity_id,
            policy_name, decision, reason_code, policy_version, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
        [
          safe.timestamp,
          safe.trace_id,
          safe.user_id,
          safe.operation,
          safe.entity_type,
          safe.entity_id,
          safe.policy_name,
          safe.decision,
          safe.reason_code,
          safe.policy_version,
          JSON.stringify(safe.metadata),
        ]
      );
    } catch (err) {
      this.onError?.(err, safe);
    }
  }

  public async close(): Promise<void> {
    if (this.ownsPool) {
      await this.pool.end();
    }
  }
}

/**
 * Durable Supabase service-role sink writing sanitized policy decisions to public.policy_audit_events.
 * Strictly server-side only; RLS keeps the table inaccessible to anon/authenticated roles.
 */
export class SupabasePolicyAuditSink implements PolicyAuditSink {
  private readonly client: SupabaseClient;
  private readonly onError?: (err: unknown, event: PolicyAuditEvent) => void;

  constructor(client: SupabaseClient, options: PolicyAuditSinkOptions = {}) {
    this.client = client;
    this.onError = options.onError;
  }

  public async record(event: PolicyAuditEvent): Promise<void> {
    const safe = sanitizeAuditEvent(event);
    try {
      const { error } = await this.client.from('policy_audit_events').insert({
        created_at: safe.timestamp,
        trace_id: safe.trace_id,
        user_id: safe.user_id,
        operation: safe.operation,
        entity_type: safe.entity_type,
        entity_id: safe.entity_id,
        policy_name: safe.policy_name,
        decision: safe.decision,
        reason_code: safe.reason_code,
        policy_version: safe.policy_version,
        metadata: safe.metadata,
      });
      if (error) {
        this.onError?.(error, safe);
      }
    } catch (err) {
      this.onError?.(err, safe);
    }
  }
}

export interface EvalRunRecord {
  id?: string;
  provider: string;
  model: string;
  total_cases: number;
  passed_cases: number;
  constraint_violations: number;
  avg_tool_calls: number | null;
  avg_latency_ms: number | null;
  summary: Record<string, unknown>;
}

/**
 * Persists an evaluation run into public.eval_runs idempotently (upsert by id when provided).
 */
export async function upsertEvalRunPg(pool: pg.Pool, record: EvalRunRecord): Promise<string> {
  const safeSummary = redactSecrets(record.summary) as Record<string, unknown>;
  if (record.id) {
    const res = await pool.query(
      `INSERT INTO public.eval_runs
         (id, provider, model, total_cases, passed_cases, constraint_violations,
          avg_tool_calls, avg_latency_ms, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         total_cases = EXCLUDED.total_cases,
         passed_cases = EXCLUDED.passed_cases,
         constraint_violations = EXCLUDED.constraint_violations,
         avg_tool_calls = EXCLUDED.avg_tool_calls,
         avg_latency_ms = EXCLUDED.avg_latency_ms,
         summary = EXCLUDED.summary
       RETURNING id`,
      [
        record.id,
        record.provider,
        record.model,
        record.total_cases,
        record.passed_cases,
        record.constraint_violations,
        record.avg_tool_calls,
        record.avg_latency_ms,
        JSON.stringify(safeSummary),
      ]
    );
    return String(res.rows[0]?.id ?? record.id);
  }
  const res = await pool.query(
    `INSERT INTO public.eval_runs
       (provider, model, total_cases, passed_cases, constraint_violations,
        avg_tool_calls, avg_latency_ms, summary)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING id`,
    [
      record.provider,
      record.model,
      record.total_cases,
      record.passed_cases,
      record.constraint_violations,
      record.avg_tool_calls,
      record.avg_latency_ms,
      JSON.stringify(safeSummary),
    ]
  );
  return String(res.rows[0]?.id);
}

export async function upsertEvalRunSupabase(
  client: SupabaseClient,
  record: EvalRunRecord
): Promise<string> {
  const safeSummary = redactSecrets(record.summary) as Record<string, unknown>;
  const payload = {
    ...(record.id ? { id: record.id } : {}),
    provider: record.provider,
    model: record.model,
    total_cases: record.total_cases,
    passed_cases: record.passed_cases,
    constraint_violations: record.constraint_violations,
    avg_tool_calls: record.avg_tool_calls,
    avg_latency_ms: record.avg_latency_ms,
    summary: safeSummary,
  };
  const { data, error } = await client
    .from('eval_runs')
    .upsert(payload, { onConflict: 'id' })
    .select('id')
    .single();
  if (error) throw error;
  return String(data.id);
}
