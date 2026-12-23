import { EventEmitter } from 'node:events';
import pg from 'pg';
import type { OrderStatus } from '@twiggy/contracts';

export interface OrderStatusEventPayload {
  eventId: string;
  orderId: string;
  status: OrderStatus;
  updatedAt: string;
  reason?: string;
}

const NOTIFY_CHANNEL = 'twiggy_order_events';

/**
 * Order status event bus with optional PostgreSQL LISTEN/NOTIFY fan-out for
 * horizontally scaled multi-instance SSE delivery (no Redis/Kafka required).
 * - Always delivers locally via EventEmitter post-commit.
 * - When attachPostgres() is called, publishes & receives events across replicas.
 * - Degrades cleanly to in-process delivery if PG listener is unavailable.
 */
export class OrderEventBus {
  private readonly emitter = new EventEmitter();
  private activeSubscribers = 0;
  private listenerClient: pg.Client | null = null;
  private publisherPool: pg.Pool | null = null;
  private seenEventIds = new Set<string>();

  constructor() {
    this.emitter.setMaxListeners(500);
  }

  public async attachPostgres(databaseUrl: string, onError?: (err: unknown) => void): Promise<boolean> {
    if (!databaseUrl?.trim()) return false;
    try {
      const client = new pg.Client({ connectionString: databaseUrl });
      client.on('error', (err) => onError?.(err));
      client.on('notification', (msg) => {
        if (msg.channel !== NOTIFY_CHANNEL || !msg.payload) return;
        try {
          const parsed = JSON.parse(msg.payload) as OrderStatusEventPayload;
          if (!parsed.eventId || !parsed.orderId || this.seenEventIds.has(parsed.eventId)) return;
          this.rememberEventId(parsed.eventId);
          this.emitter.emit(`order:${parsed.orderId}`, parsed);
        } catch (err) {
          onError?.(err);
        }
      });
      await client.connect();
      await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
      this.listenerClient = client;
      this.publisherPool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
      return true;
    } catch (err) {
      onError?.(err);
      return false;
    }
  }

  private rememberEventId(id: string): void {
    this.seenEventIds.add(id);
    if (this.seenEventIds.size > 2000) {
      const first = this.seenEventIds.values().next().value;
      if (first) this.seenEventIds.delete(first);
    }
  }

  public publishStatusUpdate(payload: OrderStatusEventPayload): void {
    this.rememberEventId(payload.eventId);
    this.emitter.emit(`order:${payload.orderId}`, payload);
    if (this.publisherPool) {
      void this.publisherPool
        .query('SELECT pg_notify($1, $2)', [NOTIFY_CHANNEL, JSON.stringify(payload)])
        .catch(() => {
          // Non-fatal: local delivery already succeeded
        });
    }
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

  public async close(): Promise<void> {
    if (this.listenerClient) {
      await this.listenerClient.end().catch(() => {});
      this.listenerClient = null;
    }
    if (this.publisherPool) {
      await this.publisherPool.end().catch(() => {});
      this.publisherPool = null;
    }
  }
}
