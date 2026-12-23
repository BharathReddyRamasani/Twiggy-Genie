import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const PREFIX = 'enc:v1:';

function deriveKey(secretMaterial: string): Buffer {
  return createHash('sha256').update(secretMaterial, 'utf8').digest();
}

/**
 * Encrypts ephemeral server-side confirmation/challenge tokens before storing in
 * public.conversations.pending_confirmation_id (AES-256-GCM, 96-bit IV, 128-bit auth tag).
 */
export function encryptPendingToken(plaintext: string | null | undefined, secretMaterial: string): string | null {
  if (!plaintext) return null;
  if (plaintext.startsWith(PREFIX)) return plaintext;
  const key = deriveKey(secretMaterial);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${ct.toString('base64url')}`;
}

/**
 * Decrypts AES-256-GCM sealed tokens. Gracefully passes through unencrypted legacy
 * tokens (cfm_... / bch_...) so in-flight conversations keep working across rollout.
 * Returns null if decryption fails (tampered ciphertext or rotated key).
 */
export function decryptPendingToken(stored: string | null | undefined, secretMaterial: string): string | null {
  if (!stored) return null;
  if (!stored.startsWith(PREFIX)) return stored;
  const body = stored.slice(PREFIX.length);
  const parts = body.split('.');
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, ctB64] = parts as [string, string, string];
    const key = deriveKey(secretMaterial);
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const ct = Buffer.from(ctB64, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
