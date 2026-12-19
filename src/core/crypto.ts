import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;
const PAYLOAD_VERSION = 'v1';

function parseKeyString(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const asBase64 = Buffer.from(trimmed, 'base64');
  if (asBase64.length === KEY_BYTES) {
    return asBase64;
  }
  // Deterministically derive a 32-byte key if user supplied a passphrase
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export class SecretCipher {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== KEY_BYTES) {
      throw new Error(`Encryption key must be ${KEY_BYTES} bytes, got ${key.length}`);
    }
    this.key = key;
  }

  static fromEnvOrKeyfile(dataDir: string, envKey?: string): SecretCipher {
    if (envKey && envKey.trim().length > 0) {
      return new SecretCipher(parseKeyString(envKey));
    }

    fs.mkdirSync(dataDir, { recursive: true });
    const keyPath = path.join(dataDir, '.key');

    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, 'utf8').trim();
      if (existing.length > 0) {
        return new SecretCipher(parseKeyString(existing));
      }
    }

    const generated = crypto.randomBytes(KEY_BYTES);
    fs.writeFileSync(keyPath, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    return new SecretCipher(generated);
  }

  encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PAYLOAD_VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 4 || parts[0] !== PAYLOAD_VERSION) {
      throw new Error('Invalid encrypted secret payload format');
    }
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');

    const decipher = crypto.createDecipheriv(ALGORITHM, this.key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  }

  encryptJson<T>(value: T): string {
    return this.encrypt(JSON.stringify(value));
  }

  decryptJson<T>(payload: string): T {
    return JSON.parse(this.decrypt(payload)) as T;
  }
}
