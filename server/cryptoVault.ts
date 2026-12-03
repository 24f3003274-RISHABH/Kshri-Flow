import crypto from 'crypto';

/**
 * AES-256-GCM Server-Side Credential Vault Encryption Service.
 * Master key is derived from CREDENTIAL_ENCRYPTION_KEY in process.env,
 * with an ephemeral runtime random key fallback for local dev (never hardcoded).
 */
const EPHEMERAL_DEV_KEY = crypto.randomBytes(32);

function getMasterKey(): Buffer {
  const raw = (process.env.ENCRYPTION_MASTER_KEY || process.env.CREDENTIAL_ENCRYPTION_KEY)?.trim();
  if (!raw) {
    return EPHEMERAL_DEV_KEY;
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptSecretPayload(payload: Record<string, string>): string {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecretPayload(encryptedBlob: string): Record<string, string> {
  const parts = encryptedBlob.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted credential payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getMasterKey();
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(dataB64, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(decrypted) as Record<string, string>;
}

export function maskSecretValue(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function generateApiKey(prefix = 'kf_mcp'): { plaintext: string; hash: string; keyPrefix: string } {
  const token = crypto.randomBytes(24).toString('hex');
  const plaintext = `${prefix}_${token}`;
  const hash = hashApiKey(plaintext);
  const keyPrefix = `${plaintext.slice(0, 14)}...`;
  return { plaintext, hash, keyPrefix };
}

export function hashApiKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey, 'utf8').digest('hex');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyHmacSha256(rawBody: string, signatureHeader: string, secret: string): boolean {
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const normalized = signatureHeader.replace(/^sha256=/i, '').trim();
  return timingSafeEqualHex(expected, normalized);
}

/**
 * Verifies Stripe `Stripe-Signature` header (`t=<timestamp>,v1=<hex>`) using HMAC-SHA256.
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  stripeSigHeader: string,
  webhookSecret: string,
  toleranceSec = 300
): boolean {
  if (!stripeSigHeader || !webhookSecret) return false;
  const parts = stripeSigHeader.split(',').reduce<Record<string, string>>((acc, item) => {
    const [k, v] = item.split('=');
    if (k && v) acc[k.trim()] = v.trim();
    return acc;
  }, {});
  const timestamp = Number(parts.t);
  const signature = parts.v1;
  if (!timestamp || !signature) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > toleranceSec) return false;

  const signedPayload = `${timestamp}.${rawBody}`;
  const expected = crypto.createHmac('sha256', webhookSecret).update(signedPayload, 'utf8').digest('hex');
  return timingSafeEqualHex(expected, signature);
}

