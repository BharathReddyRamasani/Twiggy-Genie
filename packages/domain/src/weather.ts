import { z } from 'zod';

export const WeatherSnapshotSchema = z.object({
  city: z.string().min(1),
  condition: z.enum(['clear', 'rain', 'hot', 'cold', 'cloudy', 'humid', 'unknown']),
  temperature_c: z.number().finite().min(-30).max(65),
  observed_at: z.string().datetime(),
  provider: z.string().min(1),
});
export type WeatherSnapshot = z.infer<typeof WeatherSnapshotSchema>;

export interface WeatherLookupResult {
  available: boolean;
  snapshot: WeatherSnapshot | null;
  recommendation_hint: string | null;
  cached: boolean;
  reason?: string;
}

export interface WeatherProvider {
  readonly name: string;
  getCurrentWeather(city: string): Promise<WeatherSnapshot | null>;
}

/**
 * Default safe fallback when no weather provider/credentials are configured.
 * Never fabricates live weather data.
 */
export class DisabledWeatherProvider implements WeatherProvider {
  public readonly name = 'disabled';
  public async getCurrentWeather(_city: string): Promise<WeatherSnapshot | null> {
    return null;
  }
}

const OpenWeatherResponseSchema = z.object({
  main: z.object({ temp: z.number().finite() }),
  weather: z.array(z.object({ main: z.string(), description: z.string().optional() })).min(1),
});

function mapCondition(main: string, tempC: number): WeatherSnapshot['condition'] {
  const m = main.trim().toLowerCase();
  if (m.includes('rain') || m.includes('drizzle') || m.includes('thunder')) return 'rain';
  if (tempC >= 33) return 'hot';
  if (tempC <= 16) return 'cold';
  if (m.includes('cloud') || m.includes('mist') || m.includes('haze') || m.includes('fog')) return 'cloudy';
  if (m.includes('clear')) return 'clear';
  return 'unknown';
}

/**
 * Server-side HTTP weather provider adapter (OpenWeather-compatible).
 * Uses strict request timeout & Zod validation; never stores secrets in frontend.
 */
export class OpenWeatherProvider implements WeatherProvider {
  public readonly name = 'openweather';

  constructor(
    private readonly apiKey: string,
    private readonly timeoutMs = 2500,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  public async getCurrentWeather(city: string): Promise<WeatherSnapshot | null> {
    const cleanCity = city.trim();
    if (!cleanCity || !this.apiKey.trim()) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = `https://api.openweathermap.org/data/2.5/weather?q=${encodeURIComponent(cleanCity)},IN&units=metric&appid=${encodeURIComponent(this.apiKey)}`;
      const res = await this.fetchImpl(url, { signal: controller.signal });
      if (!res.ok) return null;
      const raw = await res.json();
      const parsed = OpenWeatherResponseSchema.safeParse(raw);
      if (!parsed.success) return null;

      const tempC = Math.round(parsed.data.main.temp * 10) / 10;
      const snapshot: WeatherSnapshot = {
        city: cleanCity,
        condition: mapCondition(parsed.data.weather[0]!.main, tempC),
        temperature_c: tempC,
        observed_at: new Date().toISOString(),
        provider: this.name,
      };
      const checked = WeatherSnapshotSchema.safeParse(snapshot);
      return checked.success ? checked.data : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Soft recommendation-only meal hint. NEVER overrides diet, allergens, budget,
 * opening hours, availability, pricing, ETA, or user instructions.
 */
export function buildWeatherRecommendationHint(snapshot: WeatherSnapshot | null): string | null {
  if (!snapshot) return null;
  switch (snapshot.condition) {
    case 'rain':
      return `Soft suggestion (rainy, ${snapshot.temperature_c}°C in ${snapshot.city}): warm meals, soups, or comfort dishes may fit well — only if they satisfy your diet, allergen, and budget rules.`;
    case 'hot':
      return `Soft suggestion (hot, ${snapshot.temperature_c}°C in ${snapshot.city}): lighter meals, salads, or chilled drinks may feel refreshing — only if they satisfy your diet, allergen, and budget rules.`;
    case 'cold':
      return `Soft suggestion (cool, ${snapshot.temperature_c}°C in ${snapshot.city}): hot, hearty dishes may fit well — only if they satisfy your diet, allergen, and budget rules.`;
    default:
      return null;
  }
}

export class WeatherService {
  private readonly cache = new Map<string, { expiresAt: number; snapshot: WeatherSnapshot | null }>();

  constructor(
    private readonly provider: WeatherProvider = new DisabledWeatherProvider(),
    private readonly ttlMs = 15 * 60 * 1000,
    private readonly nowFn: () => number = () => Date.now()
  ) {}

  public async getCityWeatherHint(city: string): Promise<WeatherLookupResult> {
    const key = city.trim().toLowerCase();
    if (!key) {
      return {
        available: false,
        snapshot: null,
        recommendation_hint: null,
        cached: false,
        reason: 'Missing city.',
      };
    }

    if (this.provider.name === 'disabled') {
      return {
        available: false,
        snapshot: null,
        recommendation_hint: null,
        cached: false,
        reason: 'No weather provider configured (optional external dependency).',
      };
    }

    const now = this.nowFn();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) {
      return {
        available: cached.snapshot !== null,
        snapshot: cached.snapshot,
        recommendation_hint: buildWeatherRecommendationHint(cached.snapshot),
        cached: true,
        ...(cached.snapshot === null ? { reason: 'Weather provider unavailable (cached fallback).' } : {}),
      };
    }

    try {
      const snapshot = await this.provider.getCurrentWeather(city);
      this.cache.set(key, {
        expiresAt: now + (snapshot ? this.ttlMs : Math.min(this.ttlMs, 60_000)),
        snapshot,
      });
      return {
        available: snapshot !== null,
        snapshot,
        recommendation_hint: buildWeatherRecommendationHint(snapshot),
        cached: false,
        ...(snapshot === null ? { reason: 'Weather provider unavailable or timed out.' } : {}),
      };
    } catch {
      return {
        available: false,
        snapshot: null,
        recommendation_hint: null,
        cached: false,
        reason: 'Weather lookup failed gracefully.',
      };
    }
  }

  public clearCache(): void {
    this.cache.clear();
  }
}
