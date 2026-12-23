import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { type OrderGroupView, type OrderStatus, type OrderView } from '@twiggy/contracts';
import { LiveOrderStatus, type ConnectionState } from '../components/OrderTracking';
import { Shell } from '../components/Shell';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';

export function OrdersPage() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [groups, setGroups] = useState<OrderGroupView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    Promise.all([api.listOrderGroups(token).catch(() => []), api.listOrders(token)])
      .then(([g, o]) => {
        setGroups(g);
        setOrders(o.filter((ord) => !ord.order_group_id));
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load orders.'))
      .finally(() => setLoading(false));
  }, [token]);

  return (
    <Shell title="Previous orders" showRightCart={false}>
      <div className="p-4 lg:p-6 max-w-4xl w-full mx-auto flex flex-col gap-4">
        {error && (
          <div role="alert" className="bg-error-container text-on-error-container px-4 py-3 rounded-[8px] text-[14px]">
            {error}
          </div>
        )}
        {loading ? (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-8 text-center text-muted-gray-green">
            Loading orders...
          </div>
        ) : groups.length === 0 && orders.length === 0 ? (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-10 text-center flex flex-col items-center gap-3">
            <span className="material-symbols-outlined text-[32px] text-outline">receipt_long</span>
            <p className="font-title text-[16px] font-semibold">No orders yet</p>
            <button
              type="button"
              onClick={() => navigate('/discover')}
              className="bg-deep-forest-green text-white px-4 py-2 rounded-[8px] font-label text-[13px] font-semibold"
            >
              Order your first meal
            </button>
          </div>
        ) : (
          <>
            {groups.map((group) => (
              <div
                key={group.id}
                className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-5 flex flex-col gap-3"
              >
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="flex flex-col gap-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => navigate(`/orders/${group.id}`)}
                        className="font-title text-[16px] font-semibold text-deep-forest-green hover:underline"
                      >
                        {group.restaurant_count > 1
                          ? `Combined checkout (${group.restaurant_count} restaurants)`
                          : group.orders[0]?.restaurant_name ?? 'Order'}
                      </button>
                      <span
                        className={`font-label text-[11px] font-semibold px-2 py-0.5 rounded-[6px] ${
                          group.status === 'CANCELLED'
                            ? 'bg-error-container text-on-error-container'
                            : group.status === 'DELIVERED'
                              ? 'bg-success-container text-on-success-container'
                              : 'bg-warning-container text-on-warning-container'
                        }`}
                      >
                        {group.status}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-muted-gray-green">
                      Group {group.id.slice(0, 8)}… • {new Date(group.placed_at).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <span className="font-mono text-[16px] font-medium tabular-nums text-deep-charcoal shrink-0">
                    {group.total_formatted}
                  </span>
                </div>

                <div className="flex flex-col gap-2 pt-2 border-t border-soft-neutral-border">
                  {group.orders.map((child) => (
                    <button
                      key={child.id}
                      type="button"
                      onClick={() => navigate(`/orders/${child.id}`)}
                      className="text-left bg-surface-container-low border border-soft-neutral-border rounded-[8px] px-3 py-2 hover:border-deep-forest-green flex items-center justify-between gap-3"
                    >
                      <div className="flex flex-col min-w-0">
                        <span className="text-[13px] font-semibold text-deep-charcoal truncate">
                          {child.restaurant_name} <span className="font-normal text-muted-gray-green">• {child.status}</span>
                        </span>
                        <span className="text-[12px] text-muted-gray-green truncate">
                          {child.items.map((i) => `${i.quantity}× ${i.dish_name}`).join(', ')}
                        </span>
                      </div>
                      <span className="font-mono text-[13px] shrink-0">{child.total_formatted}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {orders.map((order) => (
            <button
              key={order.id}
              type="button"
              onClick={() => navigate(`/orders/${order.id}`)}
              className="text-left bg-surface-container border border-soft-neutral-border rounded-[12px] p-5 hover:border-deep-forest-green transition-colors flex items-center justify-between gap-4"
            >
              <div className="flex flex-col gap-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-title text-[16px] font-semibold text-deep-charcoal">
                    {order.restaurant_name}
                  </span>
                  <span
                    className={`font-label text-[11px] font-semibold px-2 py-0.5 rounded-[6px] ${
                      order.status === 'CANCELLED'
                        ? 'bg-error-container text-on-error-container'
                        : order.status === 'DELIVERED'
                          ? 'bg-success-container text-on-success-container'
                          : 'bg-warning-container text-on-warning-container'
                    }`}
                  >
                    {order.status}
                  </span>
                </div>
                <span className="text-[13px] text-muted-gray-green truncate">
                  {order.items.map((i) => `${i.quantity}× ${i.dish_name}`).join(', ')}
                </span>
                <span className="font-mono text-[11px] text-muted-gray-green">
                  {order.id} • {new Date(order.placed_at).toLocaleString('en-IN')}
                </span>
              </div>
              <span className="font-mono text-[16px] font-medium tabular-nums text-deep-charcoal shrink-0">
                {order.total_formatted}
              </span>
            </button>
            ))}</>
        )}
      </div>
    </Shell>
  );
}

export function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { token } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const justPlaced = Boolean((location.state as { justPlaced?: boolean } | null)?.justPlaced);

  const [order, setOrder] = useState<OrderView | null>(null);
  const [group, setGroup] = useState<OrderGroupView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [connState, setConnState] = useState<ConnectionState>('reconnecting');

  const loadOrder = async () => {
    if (!token || !id) return;
    try {
      const res = await api.trackOrder(token, id);
      if ('is_group' in res) {
        setGroup(res);
        setOrder(null);
        setError(null);
        if (res.status === 'DELIVERED') setConnState('completed');
        else if (res.status === 'CANCELLED') setConnState('cancelled');
      } else {
        setOrder(res);
        setGroup(null);
        setError(null);
        if (res.status === 'DELIVERED') setConnState('completed');
        else if (res.status === 'CANCELLED') setConnState('cancelled');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load order.');
    }
  };

  useEffect(() => {
    void loadOrder();
    if (!token || !id) return;

    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    const unsubscribe = api.subscribeOrderEvents(token, id, {
      onOpen: () => {
        setConnState('connected');
        if (fallbackTimer) {
          clearInterval(fallbackTimer);
          fallbackTimer = null;
        }
      },
      onUpdate: (ev) => {
        setOrder((prev) => {
          if (!prev) return prev;
          // Stale-event guard
          if (new Date(ev.updatedAt).getTime() < new Date(prev.updated_at).getTime()) return prev;
          return { ...prev, status: ev.status as OrderStatus, updated_at: ev.updatedAt };
        });
        if (ev.status === 'DELIVERED') setConnState('completed');
        else if (ev.status === 'CANCELLED') setConnState('cancelled');
        void loadOrder();
      },
      onError: () => {
        setConnState('disconnected');
        if (!fallbackTimer) {
          fallbackTimer = setInterval(() => void loadOrder(), 8000);
        }
      },
    });

    return () => {
      unsubscribe();
      if (fallbackTimer) clearInterval(fallbackTimer);
    };
  }, [token, id]);

  const handleCancel = async () => {
    if (!token || !id) return;
    setCancelling(true);
    setError(null);
    try {
      const updated = await api.cancelOrder(token, id, 'Cancelled by user from tracking page.');
      if ('is_group' in updated) {
        setGroup(updated);
      } else {
        setOrder(updated);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Order could not be cancelled.');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <Shell title="Live order tracking" showRightCart={false}>
      <div className="p-4 lg:p-6 max-w-3xl w-full mx-auto flex flex-col gap-5">
        <button
          type="button"
          onClick={() => navigate('/orders')}
          className="inline-flex items-center gap-1 text-[13px] font-semibold text-deep-forest-green w-fit hover:underline"
        >
          <span className="material-symbols-outlined text-[16px]">arrow_back</span>
          All orders
        </button>

        {justPlaced && group && (
          <div className="bg-success-container border border-deep-forest-green/30 text-on-success-container rounded-[12px] p-4 flex items-center gap-3">
            <span className="material-symbols-outlined text-[24px]" style={{ fontVariationSettings: "'FILL' 1" }}>
              check_circle
            </span>
            <div>
              <p className="font-title text-[15px] font-semibold">
                Combined checkout placed ({group.restaurant_count} independent restaurant orders)!
              </p>
              <p className="text-[13px]">Each kitchen prepares and delivers independently with its own live status and ETA.</p>
            </div>
          </div>
        )}

        {group && (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 flex flex-col gap-5">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 className="font-headline text-[20px] font-bold text-deep-charcoal">
                  Combined checkout ({group.restaurant_count} restaurants)
                </h2>
                <p className="font-mono text-[12px] text-muted-gray-green mt-0.5">
                  Group ID: {group.id} • Total: {group.total_formatted}
                </p>
              </div>
              <span
                className={`font-label text-[12px] font-semibold px-3 py-1 rounded-[6px] ${
                  group.status === 'CANCELLED'
                    ? 'bg-error-container text-on-error-container'
                    : 'bg-success-container text-on-success-container'
                }`}
              >
                {group.status}
              </span>
            </div>

            <div className="text-[13px] text-muted-gray-green">
              Deliver to: {group.delivery_address}
            </div>

            <div className="flex flex-col gap-3">
              {group.orders.map((child) => (
                <div key={child.id} className="bg-surface-container-low border border-soft-neutral-border rounded-[10px] p-4 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => navigate(`/orders/${child.id}`)}
                      className="font-title text-[15px] font-semibold text-deep-forest-green hover:underline"
                    >
                      {child.restaurant_name}
                    </button>
                    <span className="font-label text-[11px] font-semibold px-2 py-0.5 rounded-[6px] bg-warning-container text-on-warning-container">
                      {child.status}
                    </span>
                  </div>
                  <div className="text-[12px] text-muted-gray-green">
                    ETA: {child.eta_minutes} mins{child.eta_is_approximate ? ' (approx.)' : ''} • Order ID: <span className="font-mono">{child.id}</span>
                  </div>
                  <div className="flex flex-col gap-1 text-[13px]">
                    {child.items.map((it) => (
                      <div key={it.id} className="flex justify-between">
                        <span>{it.quantity}× {it.dish_name}</span>
                        <span className="font-mono tabular-nums">{it.line_total_formatted}</span>
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center justify-between pt-1.5 border-t border-soft-neutral-border text-[13px] font-semibold">
                    <span>Restaurant total</span>
                    <span className="font-mono tabular-nums">{child.total_formatted}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={loadOrder}
                className="border border-soft-neutral-border bg-warm-ivory px-3 py-2 rounded-[8px] font-label text-[12px] font-semibold text-deep-charcoal"
              >
                Refresh status
              </button>
              {(group.cancellable || group.partially_cancellable) && (
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={handleCancel}
                  className="border border-error text-error px-3 py-2 rounded-[8px] font-label text-[12px] font-semibold hover:bg-error-container disabled:opacity-50"
                >
                  {cancelling ? 'Cancelling...' : 'Cancel entire checkout'}
                </button>
              )}
            </div>
          </div>
        )}

        {justPlaced && order && (
          <div className="bg-success-container border border-deep-forest-green/30 text-on-success-container rounded-[12px] p-4 flex items-center gap-3">
            <span className="material-symbols-outlined text-[24px]" style={{ fontVariationSettings: "'FILL' 1" }}>
              check_circle
            </span>
            <div>
              <p className="font-title text-[15px] font-semibold">Order placed successfully!</p>
              <p className="text-[13px]">Your order is confirmed with {order.restaurant_name} and will advance through live stages automatically.</p>
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="bg-error-container text-on-error-container px-4 py-3 rounded-[8px] text-[14px]">
            {error}
          </div>
        )}

        {order && (
          <>
            <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 flex flex-col gap-5">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h2 className="font-headline text-[20px] font-bold text-deep-charcoal">
                    {order.restaurant_name}
                  </h2>
                  <p className="font-mono text-[12px] text-muted-gray-green mt-0.5">Order ID: {order.id}</p>
                </div>
                <span
                  className={`font-label text-[12px] font-semibold px-3 py-1 rounded-[6px] ${
                    order.status === 'CANCELLED'
                      ? 'bg-error-container text-on-error-container'
                      : 'bg-success-container text-on-success-container'
                  }`}
                >
                  {order.status}
                </span>
              </div>

              <LiveOrderStatus
                status={order.status}
                updatedAt={order.updated_at}
                etaMinutes={order.eta_minutes}
                etaIsApproximate={order.eta_is_approximate}
                connectionState={connState}
              />

              <div className="text-[13px] text-muted-gray-green">
                Deliver to: {order.delivery_address}
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={loadOrder}
                  className="border border-soft-neutral-border bg-warm-ivory px-3 py-2 rounded-[8px] font-label text-[12px] font-semibold text-deep-charcoal"
                >
                  Refresh status
                </button>
                {order.cancellable && (
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={handleCancel}
                    className="border border-error text-error px-3 py-2 rounded-[8px] font-label text-[12px] font-semibold hover:bg-error-container disabled:opacity-50"
                  >
                    {cancelling ? 'Cancelling...' : 'Cancel order'}
                  </button>
                )}
              </div>
            </div>

            <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-5 flex flex-col gap-3">
              <h3 className="font-title text-[16px] font-semibold">Itemized summary</h3>
              {order.items.map((it) => (
                <div key={it.id} className="flex justify-between text-[14px]">
                  <span>{it.quantity}× {it.dish_name}</span>
                  <span className="font-mono tabular-nums">{it.line_total_formatted}</span>
                </div>
              ))}
              <div className="flex justify-between pt-2 border-t border-soft-neutral-border font-bold">
                <span>Total</span>
                <span className="font-mono tabular-nums">{order.total_formatted}</span>
              </div>
            </div>

            <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-5 flex flex-col gap-2">
              <h3 className="font-title text-[16px] font-semibold">Status timeline</h3>
              {order.status_history.map((ev) => (
                <div key={ev.id} className="flex items-start justify-between gap-2 text-[13px] py-1.5 border-b border-soft-neutral-border last:border-b-0">
                  <div>
                    <span className="font-semibold text-deep-charcoal">{ev.to_status}</span>
                    <span className="text-muted-gray-green"> — {ev.reason}</span>
                  </div>
                  <span className="font-mono text-[11px] text-muted-gray-green shrink-0">
                    {new Date(ev.created_at).toLocaleTimeString('en-IN')}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Shell>
  );
}
