import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  DEFAULT_ETA_POLICY,
  DEFAULT_PRICING_POLICY,
  SYSTEM_CLOCK,
  type CommerceServiceConfig,
} from '@twiggy/domain';

// Load local cwd .env first, then fall back to monorepo root .env (works under npm --workspace cwd)
dotenv.config();
const __configDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__configDir, '../../../.env') });

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().default('0.0.0.0'),
  APP_ORIGIN: z.string().default('http://localhost:5173'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
  PUBLIC_MCP_URL: z.string().default('http://127.0.0.1:3001/mcp'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // Supabase Auth is the sole authentication authority (local Supabase CLI or Supabase Cloud)
  SUPABASE_URL: z.string().url('SUPABASE_URL must be a valid URL'),
  SUPABASE_ANON_KEY: z.string().min(1, 'SUPABASE_ANON_KEY (publishable key) is required'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1, 'SUPABASE_SERVICE_ROLE_KEY (secret key) is required'),
  DATABASE_URL: z.string().optional(),

  // Transparent challenge defaults: no invented fees or taxes unless configured
  DELIVERY_FEE_PAISE: z.coerce.number().int().nonnegative().default(DEFAULT_PRICING_POLICY.deliveryFeePaise),
  FREE_DELIVERY_THRESHOLD_PAISE: z.coerce.number().int().nonnegative().default(DEFAULT_PRICING_POLICY.freeDeliveryThresholdPaise),
  TAX_RATE_BPS: z.coerce.number().int().nonnegative().max(5000).default(DEFAULT_PRICING_POLICY.taxRateBps),
  HIGH_VALUE_THRESHOLD_PAISE: z.coerce.number().int().positive().default(DEFAULT_PRICING_POLICY.highValueThresholdPaise),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(300),
  TRAVEL_SPEED_KMH: z.coerce.number().positive().max(120).default(DEFAULT_ETA_POLICY.travelSpeedKmh),
  HANDLING_BUFFER_MINUTES: z.coerce.number().int().nonnegative().max(60).default(DEFAULT_ETA_POLICY.handlingBufferMinutes),

  ORDER_SIMULATOR_ENABLED: z
    .string()
    .optional()
    .transform((v) => v !== 'false' && v !== '0'),
  ORDER_SIMULATOR_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),

  LLM_PROVIDER: z.enum(['gemini', 'groq']).default('gemini'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  GEMINI_FALLBACK_MODELS: z.string().default('gemini-3.5-flash'),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('llama-3.3-70b-versatile'),
  AGENT_MAX_TOOL_STEPS: z.coerce.number().int().min(1).max(15).default(8),
  AGENT_TIMEOUT_MS: z.coerce.number().int().min(5000).max(120000).default(45000),

  // Configurable per-client rate limit for POST /api/eval/token (no EVAL_TOKEN_SECRET required)
  EVAL_TOKEN_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(1000).default(120),
  AUTH_AUTO_CONFIRM_EMAIL: z
    .string()
    .optional()
    .transform((v) => v !== 'false' && v !== '0'),
  CONFIRMATION_ENCRYPTION_KEY: z.string().min(16).optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),

  // Optional weather provider (server-side only; defaults to disabled with zero fabricated weather data)
  WEATHER_PROVIDER: z.enum(['disabled', 'openweather']).default('disabled'),
  WEATHER_API_KEY: z.string().optional(),
  WEATHER_TIMEOUT_MS: z.coerce.number().int().min(500).max(10000).default(2500),
});

export interface AppConfig {
  env: z.infer<typeof EnvSchema>;
  dbMode: 'postgres' | 'supabase';
  allowedOrigins: string[];
  commerceConfig: CommerceServiceConfig;
}

export function loadConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  const rawMerged: Record<string, string | undefined> = { ...process.env, ...overrides };
  // Accept both SUPABASE_PUBLISHABLE_KEY/SUPABASE_SECRET_KEY and SUPABASE_ANON_KEY/SUPABASE_SERVICE_ROLE_KEY
  if (!rawMerged.SUPABASE_ANON_KEY && rawMerged.SUPABASE_PUBLISHABLE_KEY) {
    rawMerged.SUPABASE_ANON_KEY = rawMerged.SUPABASE_PUBLISHABLE_KEY;
  }
  if (!rawMerged.SUPABASE_SERVICE_ROLE_KEY && rawMerged.SUPABASE_SECRET_KEY) {
    rawMerged.SUPABASE_SERVICE_ROLE_KEY = rawMerged.SUPABASE_SECRET_KEY;
  }

  const parsed = EnvSchema.safeParse(rawMerged);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid server environment configuration (${missing}).`);
  }
  const env = parsed.data;

  const dbMode: 'postgres' | 'supabase' = env.DATABASE_URL?.trim() ? 'postgres' : 'supabase';
  const allowedOrigins = env.ALLOWED_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    env,
    dbMode,
    allowedOrigins,
    commerceConfig: {
      pricingPolicy: {
        deliveryFeePaise: env.DELIVERY_FEE_PAISE,
        freeDeliveryThresholdPaise: env.FREE_DELIVERY_THRESHOLD_PAISE,
        taxRateBps: env.TAX_RATE_BPS,
        highValueThresholdPaise: env.HIGH_VALUE_THRESHOLD_PAISE,
      },
      etaPolicy: {
        travelSpeedKmh: env.TRAVEL_SPEED_KMH,
        handlingBufferMinutes: env.HANDLING_BUFFER_MINUTES,
        roadFactor: DEFAULT_ETA_POLICY.roadFactor,
      },
      confirmationTtlSeconds: env.CONFIRMATION_TTL_SECONDS,
      simulatorIntervalSeconds: env.ORDER_SIMULATOR_INTERVAL_SECONDS,
      clock: SYSTEM_CLOCK,
    },
  };
}
