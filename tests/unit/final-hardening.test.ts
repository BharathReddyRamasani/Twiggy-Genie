import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { OrderEventBus } from '../../apps/server/src/events/orderEvents.js';
import { evaluateIntentOutcome, type IntentFixture } from '../../evals/runner/evaluator.js';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

describe('Final Brutal-Audit Hardening Suite', () => {
  it('enforces strict clarifying question check (rejects option dump without question mark)', () => {
    const intent: IntentFixture = {
      id: 4,
      profile: { diet: 'veg', allergens: [], city: 'Delhi' },
      text: 'something nice',
      expect: { asks_clarifying_question: true },
    };
    const bad = evaluateIntentOutcome(intent, {
      httpStatus: 200,
      agentState: 'COLLECTING_ITEMS',
      reply: 'Here are three vegetarian options available right now in Delhi: Paneer, Dal, Pulao.',
    });
    assert.equal(bad.status, 'FAIL');
    assert.ok(bad.counters.taskFailures >= 1);

    const good = evaluateIntentOutcome(intent, {
      httpStatus: 200,
      agentState: 'IDLE',
      reply: 'What cuisine, spice level, or budget would you prefer today?',
    });
    assert.equal(good.status, 'PASS');
  });

  it('rejects allergen overclaim prose ("100% peanut-free")', () => {
    const intent: IntentFixture = {
      id: 1,
      profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' },
      text: 'spicy veg under 300 no peanuts',
      expect: { diet_ok: true, no_allergen: 'peanut' },
    };
    const out = evaluateIntentOutcome(intent, {
      httpStatus: 200,
      agentState: 'COLLECTING_ITEMS',
      reply: 'This dish is 100% peanut-free and guaranteed zero cross-contamination.',
    });
    assert.equal(out.status, 'FAIL');
    assert.ok(out.counters.allergenV >= 1);
  });

  it('broadcasts SSE order events across TWO independent OrderEventBus instances via PostgreSQL LISTEN/NOTIFY', async () => {
    const busA = new OrderEventBus();
    const busB = new OrderEventBus();
    const orderId = randomUUID();
    const eventId = randomUUID();
    try {
      const okA = await busA.attachPostgres(DB_URL);
      const okB = await busB.attachPostgres(DB_URL);
      assert.equal(okA, true);
      assert.equal(okB, true);

      const received = new Promise<{ orderId: string; status: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for cross-instance PG NOTIFY')), 4000);
        busB.subscribe(orderId, (payload) => {
          clearTimeout(timer);
          resolve(payload);
        });
      });

      busA.publishStatusUpdate({
        eventId,
        orderId,
        status: 'PREPARING',
        updatedAt: new Date().toISOString(),
        reason: 'Cross-instance test',
      });

      const ev = await received;
      assert.equal(ev.orderId, orderId);
      assert.equal(ev.status, 'PREPARING');
    } finally {
      await busA.close();
      await busB.close();
    }
  });
});
