import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Dish, Profile, Restaurant } from '@twiggy/contracts';
import {
  DisabledWeatherProvider,
  OpenWeatherProvider,
  WeatherService,
  buildWeatherRecommendationHint,
  createFixedClock,
  rankSafeSubstitutions,
} from '../../packages/domain/src/index.js';
import {
  VOICE_INITIAL_TIMEOUT_MS,
  VOICE_SILENCE_TIMEOUT_MS,
  createSpeechRecognizer,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  stopSpeaking,
} from '../../apps/web/src/lib/speech.js';

const baseProfile: Profile = {
  id: '00000000-0000-0000-0000-0000000000aa',
  full_name: 'Test User',
  city: 'Bengaluru',
  delivery_address: 'Indiranagar',
  delivery_lat: 12.9716,
  delivery_lng: 77.5946,
  diet: 'veg',
  diet_enforcement_mode: 'strict',
  allergens: ['peanut'],
  default_budget_paise: 40000,
  is_eval_user: true,
};

const openRest: Restaurant = {
  id: 'R010',
  source_id: 'R010',
  data_source: 'challenge_dataset',
  name: 'Spice Garden',
  description: 'Authentic vegetarian kitchen',
  city: 'Bengaluru',
  cuisine: 'North Indian',
  lat: 12.975,
  lng: 77.6,
  rating: 4.5,
  open_hours: '09:00-23:00',
  is_open: true,
  price_band: 2,
};

const closedRest: Restaurant = { ...openRest, id: 'R011', source_id: 'R011', is_open: false };
const otherCityRest: Restaurant = { ...openRest, id: 'R012', source_id: 'R012', city: 'Hyderabad', lat: 17.385, lng: 78.4867 };

function makeDish(overrides: Partial<Dish>): Dish {
  return {
    id: 'D100',
    source_id: 'D100',
    data_source: 'challenge_dataset',
    restaurant_id: 'R010',
    name: 'Paneer Tikka Masala',
    description: 'Rich gravy',
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 4,
    allergens: [],
    price_paise: 25000,
    prep_minutes: 12,
    rating: 4.6,
    is_available: true,
    ...overrides,
  };
}

describe('Batch B: Deterministic dish substitution ranking', () => {
  const fixedClock = createFixedClock('2026-12-21T14:30:00Z'); // 20:00 IST

  it('excludes unsafe, allergen-conflicting, closed, unavailable, missing-metadata, and cross-city candidates', () => {
    const source = makeDish({ id: 'D100', name: 'Spicy Paneer Curry', spice_level: 5, price_paise: 26000 });
    const safeMild = makeDish({ id: 'D101', name: 'Mild Paneer Butter Masala', spice_level: 2, price_paise: 25000, rating: 4.7 });
    const peanutDish = makeDish({ id: 'D102', name: 'Paneer Peanut Korma', spice_level: 1, allergens: ['peanut'] });
    const chickenDish = makeDish({ id: 'D103', name: 'Mild Chicken Curry', veg_type: 'nonveg', spice_level: 2 });
    const unknownDiet = makeDish({ id: 'D104', name: 'Mystery Paneer', veg_type: null, spice_level: 2 });
    const unavailable = makeDish({ id: 'D105', name: 'Paneer Malai', is_available: false, spice_level: 2 });
    const fromClosed = makeDish({ id: 'D106', restaurant_id: 'R011', name: 'Closed Paneer', spice_level: 2 });
    const crossCity = makeDish({ id: 'D107', restaurant_id: 'R012', name: 'Hyd Paneer', spice_level: 2 });
    const overBudget = makeDish({ id: 'D108', name: 'Royal Paneer', spice_level: 2, price_paise: 90000 });

    const ranked = rankSafeSubstitutions(
      baseProfile,
      [
        { dish: source, restaurant: openRest },
        { dish: safeMild, restaurant: openRest },
        { dish: peanutDish, restaurant: openRest },
        { dish: chickenDish, restaurant: openRest },
        { dish: unknownDiet, restaurant: openRest },
        { dish: unavailable, restaurant: openRest },
        { dish: fromClosed, restaurant: closedRest },
        { dish: crossCity, restaurant: otherCityRest },
        { dish: overBudget, restaurant: openRest },
      ],
      {
        sourceDish: source,
        sourceCuisine: openRest.cuisine,
        targetMaxSpiceLevel: 3,
        maxPricePaise: 40000,
      },
      { clock: fixedClock }
    );

    assert.equal(ranked.length, 1);
    assert.equal(ranked[0]!.dish.id, 'D101');
    assert.ok(ranked[0]!.reasons.some((r) => r.includes('Milder spice')));
    assert.ok(ranked[0]!.reasons.some((r) => r.includes('Same restaurant')));
  });

  it('produces deterministic tie-broken ordering for identical inputs', () => {
    const a = makeDish({ id: 'D202', name: 'Veg Pulao', spice_level: 2, price_paise: 20000, rating: 4.5 });
    const b = makeDish({ id: 'D201', name: 'Veg Pulao', spice_level: 2, price_paise: 20000, rating: 4.5 });
    const r1 = rankSafeSubstitutions(baseProfile, [{ dish: a, restaurant: openRest }, { dish: b, restaurant: openRest }], {}, { clock: fixedClock });
    const r2 = rankSafeSubstitutions(baseProfile, [{ dish: b, restaurant: openRest }, { dish: a, restaurant: openRest }], {}, { clock: fixedClock });
    assert.deepEqual(
      r1.map((x) => x.dish.id),
      ['D201', 'D202']
    );
    assert.deepEqual(
      r2.map((x) => x.dish.id),
      ['D201', 'D202']
    );
  });
});

describe('Batch B: Weather provider abstraction, cache, validation & fallback', () => {
  it('returns disabled fallback without fabricating weather when unconfigured', async () => {
    const svc = new WeatherService(new DisabledWeatherProvider());
    const res = await svc.getCityWeatherHint('Bengaluru');
    assert.equal(res.available, false);
    assert.equal(res.snapshot, null);
    assert.equal(res.recommendation_hint, null);
  });

  it('validates real HTTP payload, caches responses within TTL, and expires cleanly', async () => {
    let calls = 0;
    let fakeNow = 1_000_000;
    const provider = new OpenWeatherProvider('test-key', 2000, async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ main: { temp: 22.4 }, weather: [{ main: 'Rain', description: 'light rain' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    const svc = new WeatherService(provider, 60_000, () => fakeNow);

    const first = await svc.getCityWeatherHint('Bengaluru');
    assert.equal(first.available, true);
    assert.equal(first.cached, false);
    assert.equal(first.snapshot?.condition, 'rain');
    assert.ok(first.recommendation_hint?.includes('warm meals'));
    assert.equal(calls, 1);

    fakeNow += 30_000;
    const second = await svc.getCityWeatherHint('bengaluru');
    assert.equal(second.cached, true);
    assert.equal(calls, 1);

    fakeNow += 40_000; // past TTL
    const third = await svc.getCityWeatherHint('Bengaluru');
    assert.equal(third.cached, false);
    assert.equal(calls, 2);
  });

  it('fails gracefully on timeout, HTTP error, or malformed JSON', async () => {
    const errProvider = new OpenWeatherProvider('k', 500, async () => new Response('boom', { status: 503 }));
    const badJsonProvider = new OpenWeatherProvider('k', 500, async () => new Response(JSON.stringify({ foo: 'bar' }), { status: 200 }));
    const throwProvider = new OpenWeatherProvider('k', 500, async () => { throw new Error('network down'); });

    assert.equal((await new WeatherService(errProvider).getCityWeatherHint('Delhi')).available, false);
    assert.equal((await new WeatherService(badJsonProvider).getCityWeatherHint('Delhi')).available, false);
    assert.equal((await new WeatherService(throwProvider).getCityWeatherHint('Delhi')).available, false);
    assert.equal(buildWeatherRecommendationHint(null), null);
  });
});

describe('Batch C: Voice STT/TTS mocked browser tests', () => {
  it('handles unsupported browser gracefully (no crash)', () => {
    const prev = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).window = {};
      assert.equal(isSpeechRecognitionSupported(), false);
      assert.equal(isSpeechSynthesisSupported(), false);
      assert.equal(createSpeechRecognizer('en-IN'), null);
      assert.equal(speakText('Hello'), false);
    } finally {
      (globalThis as Record<string, unknown>).window = prev;
    }
  });

  it('configures continuous mic, silence constants, sanitizes TTS tokens/markdown, and cancels cleanly', () => {
    let spokenText = '';
    let cancelled = 0;
    class FakeRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult = null;
      onerror = null;
      onend = null;
      start() {}
      stop() {}
      abort() {}
    }
    class FakeUtterance {
      lang = '';
      voice = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public text: string) {}
    }

    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevUtt = (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
    try {
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = FakeUtterance;
      (globalThis as Record<string, unknown>).window = {
        SpeechRecognition: FakeRecognition,
        speechSynthesis: {
          cancel: () => { cancelled += 1; },
          pause: () => {},
          resume: () => {},
          getVoices: () => [{ lang: 'en-IN', name: 'Indian English' }],
          speak: (u: FakeUtterance) => {
            spokenText = u.text;
            u.onstart?.();
            u.onend?.();
          },
        },
      };

      assert.equal(isSpeechRecognitionSupported(), true);
      assert.equal(isSpeechSynthesisSupported(), true);
      assert.ok(VOICE_SILENCE_TIMEOUT_MS >= 4000);
      assert.ok(VOICE_INITIAL_TIMEOUT_MS >= 7000);

      const rec = createSpeechRecognizer('hi-IN');
      assert.ok(rec);
      assert.equal(rec!.continuous, true);
      assert.equal(rec!.interimResults, true);
      assert.equal(rec!.lang, 'hi-IN');

      let started = false;
      let ended = false;
      const ok = speakText('**Paneer Biryani** `D1892` ref cfm_secretToken123456', {
        locale: 'en-IN',
        onStart: () => { started = true; },
        onEnd: () => { ended = true; },
      });
      assert.equal(ok, true);
      assert.equal(started, true);
      assert.equal(ended, true);
      assert.equal(spokenText.includes('cfm_secretToken'), false);
      assert.equal(spokenText.includes('**'), false);
      assert.equal(spokenText.includes('`'), false);
      assert.ok(spokenText.includes('Paneer Biryani'));
      assert.ok(spokenText.includes('confirmation token'));

      stopSpeaking();
      assert.ok(cancelled >= 2);
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = prevUtt;
    }
  });
});
