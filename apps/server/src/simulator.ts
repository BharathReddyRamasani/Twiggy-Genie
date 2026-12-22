import { randomUUID } from 'node:crypto';
import type { CommerceRepository } from '@twiggy/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { OrderEventBus } from './events/orderEvents.js';

export class OrderSimulator {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly repo: CommerceRepository,
    private readonly intervalSeconds: number,
    private readonly logger: FastifyBaseLogger,
    private readonly eventBus?: OrderEventBus
  ) {}

  public start(): void {
    if (this.timer) return;
    const pollMs = Math.max(2000, Math.min(15000, this.intervalSeconds * 500));
    this.timer = setInterval(() => {
      void this.tick();
    }, pollMs);
    this.timer.unref();
    this.logger.info({ intervalSeconds: this.intervalSeconds, pollMs }, 'Order lifecycle simulator started');
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const dueIds = await this.repo.listDueOrderIds(50);
      let advanced = 0;
      for (const orderId of dueIds) {
        const updated = await this.repo.advanceOrderStatus(orderId, this.intervalSeconds);
        if (updated) {
          this.eventBus?.publishStatusUpdate({
            eventId: randomUUID(),
            orderId: updated.id,
            status: updated.status,
            updatedAt: updated.updated_at,
            reason: 'Automated order lifecycle transition.',
          });
          advanced += 1;
        }
      }
      return advanced;
    } catch (err) {
      this.logger.warn({ err }, 'Order simulator tick failed');
      return 0;
    } finally {
      this.running = false;
    }
  }
}
