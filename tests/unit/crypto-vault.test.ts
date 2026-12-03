import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecretPayload,
  encryptSecretPayload,
  generateApiKey,
  hashApiKey,
  maskSecretValue,
  timingSafeEqualHex,
  verifyHmacSha256,
  verifyStripeWebhookSignature,
} from '../../server/cryptoVault';

describe('AES-256-GCM Credential Vault & Signature Utilities', () => {
  it('encrypts and decrypts credential payloads round-trip with unique random IVs', () => {
    const secrets = { apiKey: 'sk_live_kshri_super_secret_123456', email: 'ops@kshri.io' };
    const blob1 = encryptSecretPayload(secrets);
    const blob2 = encryptSecretPayload(secrets);

    expect(blob1).not.toBe(blob2);
    expect(blob1.split(':')).toHaveLength(3);
    expect(blob1).not.toContain('sk_live_kshri_super_secret_123456');

    expect(decryptSecretPayload(blob1)).toEqual(secrets);
    expect(decryptSecretPayload(blob2)).toEqual(secrets);
  });

  it('rejects tampered ciphertext or authentication tags', () => {
    const blob = encryptSecretPayload({ token: 'top_secret_token_999' });
    const [iv, tag, data] = blob.split(':');
    const tamperedData = Buffer.from(data, 'base64');
    tamperedData[0] = tamperedData[0] ^ 0xff;
    const tamperedBlob = `${iv}:${tag}:${tamperedData.toString('base64')}`;

    expect(() => decryptSecretPayload(tamperedBlob)).toThrow();
    expect(() => decryptSecretPayload('invalid-blob')).toThrow(/Malformed/i);
  });

  it('masks secret values without leaking inner tokens', () => {
    expect(maskSecretValue('short')).toBe('••••••••');
    expect(maskSecretValue('sk_live_1234567890abcd')).toBe('sk_l••••abcd');
  });

  it('generates verifiable API keys and validates HMAC-SHA256 & Stripe webhook signatures', () => {
    const key = generateApiKey('kf_mcp');
    expect(key.plaintext.startsWith('kf_mcp_')).toBe(true);
    expect(timingSafeEqualHex(hashApiKey(key.plaintext), key.hash)).toBe(true);
    expect(timingSafeEqualHex(hashApiKey('kf_mcp_wrong'), key.hash)).toBe(false);

    const secret = 'whsec_test_signing_secret';
    const rawBody = JSON.stringify({ event: 'lead.created', id: 42 });
    const validSig = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');

    expect(verifyHmacSha256(rawBody, `sha256=${validSig}`, secret)).toBe(true);
    expect(verifyHmacSha256(rawBody, 'sha256=deadbeef', secret)).toBe(false);

    const ts = Math.floor(Date.now() / 1000);
    const stripeSig = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
    expect(verifyStripeWebhookSignature(rawBody, `t=${ts},v1=${stripeSig}`, secret)).toBe(true);
    expect(verifyStripeWebhookSignature(rawBody, `t=${ts - 9999},v1=${stripeSig}`, secret)).toBe(false);
  });
});
