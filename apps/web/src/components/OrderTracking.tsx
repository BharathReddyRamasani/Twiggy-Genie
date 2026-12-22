import React from 'react';
import { ACTIVE_ORDER_LIFECYCLE, type OrderStatus } from '@twiggy/contracts';

export type ConnectionState = 'connected' | 'reconnecting' | 'disconnected' | 'completed' | 'cancelled';

export function OrderTrackingIndicator({ state }: { state: ConnectionState }) {
  const styles: Record<ConnectionState, { cls: string; dot: string; label: string }> = {
    connected: { cls: 'bg-success-container text-on-success-container', dot: 'bg-fresh-lime border border-deep-forest-green', label: 'Live updates connected' },
    reconnecting: { cls: 'bg-warning-container text-on-warning-container', dot: 'bg-warm-mango', label: 'Reconnecting...' },
    disconnected: { cls: 'bg-surface-container-high text-muted-gray-green', dot: 'bg-outline', label: 'Fallback polling' },
    completed: { cls: 'bg-success-container text-on-success-container', dot: 'bg-deep-forest-green', label: 'Order completed' },
    cancelled: { cls: 'bg-error-container text-on-error-container', dot: 'bg-error', label: 'Order cancelled' },
  };
  const cfg = styles[state];
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ${cfg.cls}`}>
      <span className={`inline-block w-2 h-2 rounded-full ${cfg.dot}`} aria-hidden="true" />
      {cfg.label}
    </span>
  );
}

export function OrderStatusTimeline({ status }: { status: OrderStatus }) {
  if (status === 'CANCELLED') {
    return (
      <div className="bg-error-container text-on-error-container rounded-[8px] px-4 py-3 text-[13px] font-semibold">
        Order cancelled. Live tracking has stopped.
      </div>
    );
  }
  const currentIdx = ACTIVE_ORDER_LIFECYCLE.indexOf(status as (typeof ACTIVE_ORDER_LIFECYCLE)[number]);
  return (
    <div className="grid grid-cols-5 gap-2">
      {ACTIVE_ORDER_LIFECYCLE.map((step, idx) => {
        const reached = idx <= currentIdx;
        return (
          <div key={step} className="flex flex-col gap-1.5">
            <div className={`h-2 rounded-full transition-colors ${reached ? 'bg-deep-forest-green' : 'bg-surface-container-high'}`} />
            <span className={`text-[10px] font-semibold leading-tight ${reached ? 'text-deep-forest-green' : 'text-muted-gray-green'}`}>
              {step.replace(/_/g, ' ')}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function LiveOrderStatus({
  status,
  updatedAt,
  etaMinutes,
  etaIsApproximate,
  connectionState,
}: {
  status: OrderStatus;
  updatedAt: string;
  etaMinutes: number;
  etaIsApproximate: boolean;
  connectionState: ConnectionState;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-title text-[16px] font-semibold text-deep-charcoal">
          Current status: {status.replace(/_/g, ' ')}
        </span>
        <OrderTrackingIndicator state={connectionState} />
      </div>
      <OrderStatusTimeline status={status} />
      <p className="text-[12px] text-muted-gray-green">
        ETA: <strong>{etaMinutes} mins{etaIsApproximate ? ' (approx.)' : ''}</strong> • Last updated: {new Date(updatedAt).toLocaleTimeString('en-IN')}
      </p>
    </div>
  );
}
