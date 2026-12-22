import { EventEmitter } from 'node:events';
import type { OrderStatus } from '@twiggy/contracts';

export interface OrderStatusEventPayload {
  eventId: string;
  orderId: string;
  status: OrderStatus;
  updatedAt: string;
  reason?: string;
}

/**
 * In-process order status event bus (single-instance SSE delivery).
 * Note: Events are published ONLY after the corresponding DB transaction succeeds.
 * For horizontally scaled multi-instance deployments, back this bus with
 * Supabase Realtime (postgres_changes on public.orders) or PostgreSQL LISTEN/NOTIFY.
 */
export class OrderEventBus {
  private readonly emitter = new EventEmitter();
  private activeSubscribers = 0;

  constructor() {
    this.emitter.setMaxListeners(500);
  }

  public publishStatusUpdate(payload: OrderStatusEventPayload): void {
    this.emitter.emit(`order:${payload.orderId}`, payload);
  }

  public subscribe(
    orderId: string,
    listener: (payload: OrderStatusEventPayload) => void
  ): () => void {
    const channel = `order:${orderId}`;
    this.emitter.on(channel, listener);
    this.activeSubscribers += 1;
    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      this.emitter.off(channel, listener);
      this.activeSubscribers = Math.max(0, this.activeSubscribers - 1);
    };
  }

  public getActiveSubscriberCount(): number {
    return this.activeSubscribers;
  }
}
