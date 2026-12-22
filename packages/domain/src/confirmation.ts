import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const DEFAULT_CONFIRMATION_TTL_SECONDS = 300; // 5 minutes

export interface GeneratedConfirmationToken {
  rawToken: string;
  tokenHash: string;
}

/**
 * Generates a 256-bit cryptographically random confirmation token.
 * Return rawToken ONCE to caller; store ONLY tokenHash (SHA-256 hex) in DB.
 */
export function generateConfirmationToken(): GeneratedConfirmationToken {
  const rawToken = `cfm_${randomBytes(32).toString('base64url')}`;
  return {
    rawToken,
    tokenHash: hashConfirmationToken(rawToken),
  };
}

export function hashConfirmationToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function hashesMatch(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length) return false;
  return timingSafeEqual(Buffer.from(aHex, 'hex'), Buffer.from(bHex, 'hex'));
}

export function computeExpiryIso(
  ttlSeconds: number = DEFAULT_CONFIRMATION_TTL_SECONDS,
  now: Date = new Date()
): string {
  return new Date(now.getTime() + Math.max(10, ttlSeconds) * 1000).toISOString();
}
