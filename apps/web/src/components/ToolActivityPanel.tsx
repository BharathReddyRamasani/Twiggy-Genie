import React from 'react';
import type { ToolTraceEvent } from '@twiggy/contracts';

interface ToolActivityPanelProps {
  traces: ToolTraceEvent[];
  defaultOpen?: boolean;
}

const POLICY_BLOCK_CODES = new Set([
  'BUDGET_LIMIT_EXCEEDED',
  'ALLERGEN_CONFLICT',
  'ALLERGEN_DATA_UNKNOWN',
  'UNSUPPORTED_ALLERGEN',
  'DIETARY_RESTRICTION_VIOLATION',
  'HIGH_VALUE_ACK_REQUIRED',
  'EXPLICIT_CONFIRMATION_REQUIRED',
  'RESTAURANT_CLOSED',
  'DISH_UNAVAILABLE',
  'CART_RESTAURANT_CONFLICT',
  'UNAUTHORIZED_RESOURCE',
]);

function isPolicyBlock(t: ToolTraceEvent): boolean {
  if (t.status !== 'failed') return false;
  const code = t.error_code ?? String(t.result_summary?.code ?? '');
  return POLICY_BLOCK_CODES.has(code);
}

function summarizeText(t: ToolTraceEvent): string {
  if (t.status === 'running') {
    return `Calling MCP tool ${t.tool_name}...`;
  }
  if (t.status === 'failed') {
    const code = t.error_code ?? String(t.result_summary?.code ?? 'ERROR');
    const msg = String(t.result_summary?.message ?? '');
    return msg ? `${code}: ${msg}` : `Failed (${code})`;
  }
  const s = t.result_summary ?? {};
  switch (t.tool_name) {
    case 'search_restaurants':
      return s.note
        ? `Searched ${s.city ?? 'your city'} (0 matches). ${String(s.note)}`
        : `Searched open kitchens in ${s.city ?? 'your city'}. Found ${s.restaurant_count ?? 0} matching restaurant(s).`;
    case 'get_menu':
      return `Loaded menu for ${s.restaurant_id ?? 'restaurant'}: ${s.item_count ?? 0} eligible item(s), ${s.excluded_count ?? 0} filtered out.`;
    case 'add_to_cart':
      return `Cart updated (${s.item_count ?? 0} item(s), total ${s.total_formatted ?? '₹0'}, v${s.cart_version ?? 1}).`;
    case 'view_cart':
      return `Fetched live cart (${s.item_count ?? 0} item(s), total ${s.total_formatted ?? '₹0'}).`;
    case 'preview_order':
      return `Created order preview (${s.total_formatted ?? '₹0'}${s.requires_high_value_ack ? ' — > ₹2,000 ack required' : ''}).`;
    case 'place_order':
      return `Order placed (${s.order_id ?? ''}, status ${s.status ?? 'PLACED'}).`;
    case 'track_order':
      return `Fetched live order status: ${s.status ?? 'unknown'}.`;
    case 'cancel_order':
      return `Order cancellation processed (status: ${s.status ?? 'CANCELLED'}).`;
    default:
      return 'Completed MCP tool execution.';
  }
}

export function ToolActivityPanel({ traces, defaultOpen = true }: ToolActivityPanelProps) {
  if (traces.length === 0) return null;

  const totalMs = traces.reduce((acc, t) => acc + (t.duration_ms ?? 0), 0);
  const completedCount = traces.filter((t) => t.status === 'completed').length;
  const failedCount = traces.filter((t) => t.status === 'failed').length;
  const runningCount = traces.filter((t) => t.status === 'running').length;

  const badgeText =
    runningCount > 0
      ? `${runningCount} running`
      : failedCount > 0
        ? `${completedCount} ok • ${failedCount} blocked`
        : `${completedCount} tool${completedCount === 1 ? '' : 's'} completed`;

  return (
    <details
      open={defaultOpen}
      className="bg-surface-container border border-soft-neutral-border rounded-[12px] overflow-hidden"
    >
      <summary className="flex items-center justify-between gap-3 px-4 py-3 cursor-pointer list-none bg-surface-container-low hover:bg-surface-container-high transition-colors">
        <div className="flex items-center gap-2 min-w-0">
          <span className="material-symbols-outlined text-deep-forest-green text-[18px]" aria-hidden="true">
            terminal
          </span>
          <span className="font-title text-[14px] font-semibold text-deep-charcoal">
            Genie Activity
          </span>
          <span
            className={`font-label text-[12px] font-semibold px-2 py-0.5 rounded-[6px] ${
              failedCount > 0
                ? 'bg-warning-container text-on-warning-container'
                : 'bg-success-container text-on-success-container'
            }`}
          >
            {badgeText}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-[12px] text-muted-gray-green tabular-nums">
            {totalMs}ms total
          </span>
          <span className="material-symbols-outlined text-outline text-[18px]" aria-hidden="true">
            expand_more
          </span>
        </div>
      </summary>

      <div className="p-4 border-t border-soft-neutral-border flex flex-col gap-3">
        {traces.map((t, idx) => {
          const policyBlocked = isPolicyBlock(t);
          return (
            <div
              key={`${t.trace_id}-${t.status}-${idx}`}
              className={`flex items-start justify-between gap-3 ${idx > 0 ? 'pt-3 border-t border-soft-neutral-border' : ''}`}
            >
              <div className="flex items-start gap-2 min-w-0">
                <span
                  className={`material-symbols-outlined text-[18px] mt-0.5 shrink-0 ${
                    t.status === 'completed'
                      ? 'text-success'
                      : policyBlocked
                        ? 'text-warning'
                        : t.status === 'failed'
                          ? 'text-error'
                          : 'text-warning'
                  }`}
                  style={{ fontVariationSettings: "'FILL' 1" }}
                  aria-hidden="true"
                >
                  {t.status === 'completed'
                    ? 'check_circle'
                    : policyBlocked
                      ? 'shield'
                      : t.status === 'failed'
                        ? 'error'
                        : 'progress_activity'}
                </span>
                <div className="flex flex-col gap-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <code className="font-mono text-[13px] font-medium text-deep-charcoal">
                      {t.tool_name}
                    </code>
                    <span
                      className={`font-label text-[11px] font-semibold px-1.5 py-0.5 rounded-[6px] ${
                        t.status === 'completed'
                          ? 'bg-success-container text-on-success-container'
                          : policyBlocked
                            ? 'bg-warning-container text-on-warning-container'
                            : t.status === 'failed'
                              ? 'bg-error-container text-on-error-container'
                              : 'bg-warning-container text-on-warning-container'
                      }`}
                    >
                      {t.status === 'completed'
                        ? 'Completed'
                        : policyBlocked
                          ? 'Blocked by policy'
                          : t.status === 'failed'
                            ? 'Failed'
                            : 'Running'}
                    </span>
                  </div>
                  <p className="font-body text-[13px] text-muted-gray-green break-words">
                    {summarizeText(t)}
                  </p>
                </div>
              </div>
              {typeof t.duration_ms === 'number' && (
                <span className="font-mono text-[12px] text-muted-gray-green tabular-nums shrink-0">
                  {t.duration_ms}ms
                </span>
              )}
            </div>
          );
        })}
      </div>
    </details>
  );
}
