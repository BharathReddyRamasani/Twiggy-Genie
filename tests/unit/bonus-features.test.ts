import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { UserPreference } from '../../packages/contracts/src/index.js';
import {
  buildLanguageInstruction,
  detectLanguage,
  extractExplicitPreferences,
  formatCompactPreferenceContext,
  resolveResponseLanguage,
} from '../../packages/domain/src/index.js';
import { OrderEventBus } from '../../apps/server/src/events/orderEvents.js';

describe('Feature 1 — Persistent AI Preference Memory', () => {
  it('extracts explicit persistent preferences cleanly', () => {
    const res = extractExplicitPreferences('I usually prefer South Indian food and medium spicy dishes.');
    const keys = res.map((r) => `${r.preference_key}=${r.preference_value}`).sort();
    assert.deepEqual(keys, ['preferred_cuisine=South Indian', 'preferred_spice_level=medium']);
    for (const r of res) assert.equal(r.source, 'explicit');
  });

  it('does NOT persist temporary one-off requests', () => {
    assert.deepEqual(extractExplicitPreferences('Today I want something very spicy.'), []);
    assert.deepEqual(extractExplicitPreferences('Right now give me Chinese food.'), []);
    assert.deepEqual(extractExplicitPreferences('Abhi biryani order karo.'), []);
  });

  it('extracts explicit language & disliked ingredient without touching diet/allergens', () => {
    const res = extractExplicitPreferences('Always respond in Hinglish and I dislike mushrooms.');
    const map = new Map(res.map((r) => [r.preference_key, r.preference_value]));
    assert.equal(map.get('preferred_language'), 'hinglish');
    assert.equal(map.get('disliked_ingredient'), 'mushrooms');
  });

  it('formats compact preference context with safety-priority framing', () => {
    const prefs: UserPreference[] = [
      {
        id: '1',
        user_id: 'u1',
        preference_key: 'preferred_cuisine',
        preference_value: 'South Indian',
        source: 'explicit',
        confidence: 0.95,
        last_confirmed_at: null,
        expires_at: null,
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: '2',
        user_id: 'u1',
        preference_key: 'old_pref',
        preference_value: 'Seafood',
        source: 'inferred',
        confidence: 0.6,
        last_confirmed_at: null,
        expires_at: null,
        is_active: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];
    const ctx = formatCompactPreferenceContext(prefs);
    assert.ok(ctx.includes('preferred_cuisine="South Indian"'));
    assert.ok(!ctx.includes('old_pref'));
    assert.ok(ctx.includes('lower priority than allergens'));
  });
});

describe('Feature 2 — Real-Time Order Tracking EventBus', () => {
  it('delivers updates strictly to matching order subscribers and cleans up cleanly', () => {
    const bus = new OrderEventBus();
    const gotA: string[] = [];
    const gotB: string[] = [];

    const unsubA = bus.subscribe('order-A', (p) => gotA.push(p.status));
    const unsubB = bus.subscribe('order-B', (p) => gotB.push(p.status));
    assert.equal(bus.getActiveSubscriberCount(), 2);

    bus.publishStatusUpdate({
      eventId: 'e1',
      orderId: 'order-A',
      status: 'ACCEPTED',
      updatedAt: new Date().toISOString(),
    });
    assert.deepEqual(gotA, ['ACCEPTED']);
    assert.deepEqual(gotB, []);

    unsubA();
    unsubA(); // idempotent cleanup
    assert.equal(bus.getActiveSubscriberCount(), 1);

    bus.publishStatusUpdate({
      eventId: 'e2',
      orderId: 'order-A',
      status: 'PREPARING',
      updatedAt: new Date().toISOString(),
    });
    assert.deepEqual(gotA, ['ACCEPTED']);

    unsubB();
    assert.equal(bus.getActiveSubscriberCount(), 0);
  });
});

describe('Feature 3 — Hinglish & Multilingual Detection', () => {
  it('detects English, Hindi (Devanagari), and Hinglish accurately across all 13 multilingual fixtures', () => {
    const fixturePath = path.resolve(process.cwd(), 'evals', 'fixtures', 'multilingual-intents.v1.json');
    const fixtures = JSON.parse(readFileSync(fixturePath, 'utf8')) as Array<{
      id: string;
      lang: 'en' | 'hi' | 'hinglish';
      text: string;
    }>;
    assert.equal(fixtures.length, 13);
    for (const f of fixtures) {
      const det = detectLanguage(f.text);
      assert.equal(det.language, f.lang, `Mismatch on ${f.id}: "${f.text}" -> got ${det.language}`);
    }
  });

  it('respects explicit current turn language without overwriting saved default preference', () => {
    assert.equal(resolveResponseLanguage('Show me veg biryani', 'hinglish').language, 'hinglish');
    assert.equal(resolveResponseLanguage('Mujhe paneer chahiye under 300', 'en').language, 'hinglish');
    assert.equal(resolveResponseLanguage('मुझे वेज खाना दिखाओ', 'en').language, 'hi');
    assert.ok(buildLanguageInstruction('hinglish').includes('untranslated'));
    assert.ok(buildLanguageInstruction('hi').includes('Devanagari'));
  });
});
