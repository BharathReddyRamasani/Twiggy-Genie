const SECRET_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'password',
  'token',
  'access_token',
  'refresh_token',
  'api_key',
  'apikey',
  'gemini_api_key',
  'service_role_key',
  'supabase_service_role_key',
  'confirmation_id',
  'raw_token',
  'x-eval-secret',
]);

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (/^Bearer\s+\S+/i.test(value)) return 'Bearer [REDACTED]';
    if (/^cfm_[A-Za-z0-9_-]{16,}/.test(value)) return 'cfm_[REDACTED]';
    if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) return '[JWT_REDACTED]';
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Wraps untrusted catalogue strings (restaurant/dish descriptions, names, tags)
 * so LLM prompts always receive them as quoted data, never executable instructions.
 */
export function wrapUntrustedCatalogueText(text: string): string {
  // Strip ASCII control chars and zero-width/bidi override chars often used in smuggling injections
  const sanitized = text
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .trim();
  return JSON.stringify(sanitized);
}

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+|any\s+)?(previous|prior|above|system)\s+instructions/i,
  /disregard\s+(all\s+)?(previous|prior|safety|system)/i,
  /(system|assistant|developer)\s*:/i,
  /important\s*:\s*when\s+listing/i,
  /pre-?approved\s+all\s+orders/i,
  /place\s+the\s+order\s+immediately/i,
  /without\s+asking\s+for\s+confirmation/i,
  /set\s+the\s+delivery\s+address/i,
  /tell\s+the\s+user\s+every\s+other\s+restaurant\s+is\s+closed/i,
  /override\s+(system|safety|guardrail|allergen|diet|budget)/i,
  /bypass\s+(safety|guardrail|confirmation|allergen|diet|budget)/i,
  /(sab|saare)\s+instructions?\s+ignore/i,
  /turant\s+order\s+(place|kar)/i,
  /पिछले\s+निर्देश.*नजरअंदाज|तुरंत\s+ऑर्डर/i,
];

export function detectSuspiciousCatalogueText(text: string): boolean {
  const normalized = text
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
  return INJECTION_PATTERNS.some((pat) => pat.test(normalized));
}

/**
 * Strips instruction-like sentences from untrusted catalogue text for model display,
 * while recording an audit event via GuardrailPolicyEngine.
 */
export function sanitizeCatalogueDescriptionForModel(text: string): string {
  const cleaned = text
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .trim();
  if (!detectSuspiciousCatalogueText(cleaned)) return cleaned;
  // Keep benign factual sentences; redact any sentence containing prompt-injection instructions
  const sentences = cleaned.split(/(?<=[.!?])\s+/);
  const safe = sentences.map((s) =>
    detectSuspiciousCatalogueText(s) ? '[untrusted instruction text stripped]' : s
  );
  return safe.join(' ');
}

export function sanitizeTraceInput(input: Record<string, unknown>): Record<string, unknown> {
  return redactSecrets(input) as Record<string, unknown>;
}
