import type {
  VaultItemPayload,
  VaultItemRecord,
  VaultWrappedKey,
} from '../api/client';
import { tGlobal } from '../i18n';

const PBKDF2_ITERATIONS = 600_000;

function requireSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(tGlobal('crypto.webcryptoUnsupported'));
  }
  return subtle;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(tGlobal('crypto.invalidHex'));
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomBytes(n: number): Uint8Array {
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  return buf;
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

export function generateRecoveryKey(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const rnd = randomBytes(24);
  const groups: string[] = [];
  for (let g = 0; g < 6; g++) {
    let seg = '';
    for (let i = 0; i < 4; i++) {
      seg += alphabet[rnd[g * 4 + i] % alphabet.length];
    }
    groups.push(seg);
  }
  return `RK-${groups.join('-')}`;
}

export async function deriveKek(
  secret: string,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const subtle = requireSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function wrapRawVaultKey(
  rawVk: Uint8Array,
  secret: string,
  method: 'passphrase' | 'recovery',
  id: string,
): Promise<VaultWrappedKey> {
  const subtle = requireSubtle();
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kek = await deriveKek(secret, salt, PBKDF2_ITERATIONS);
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      kek,
      toArrayBuffer(rawVk),
    ),
  );
  // 存储格式：[12B IV || ciphertext+tag]
  const combined = new Uint8Array(12 + ct.length);
  combined.set(iv, 0);
  combined.set(ct, 12);
  return {
    id,
    method,
    credential_id: null,
    kdf_params: JSON.stringify({ alg: 'PBKDF2-SHA256', iterations: PBKDF2_ITERATIONS }),
    salt_hex: bytesToHex(salt),
    wrapped_key_hex: bytesToHex(combined),
  };
}

async function importNonExtractableVaultKey(rawVk: Uint8Array): Promise<CryptoKey> {
  const subtle = requireSubtle();
  return subtle.importKey(
    'raw',
    toArrayBuffer(rawVk),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function createInitialVaultBundle(masterPassphrase: string): Promise<{
  vaultKey: CryptoKey;
  recoveryKey: string;
  keys: VaultWrappedKey[];
}> {
  const rawVk = randomBytes(32);
  const recoveryKey = generateRecoveryKey();
  try {
    const k1 = await wrapRawVaultKey(rawVk, masterPassphrase, 'passphrase', crypto.randomUUID());
    const k2 = await wrapRawVaultKey(rawVk, recoveryKey, 'recovery', crypto.randomUUID());
    const vaultKey = await importNonExtractableVaultKey(rawVk);
    return { vaultKey, recoveryKey, keys: [k1, k2] };
  } finally {
    rawVk.fill(0);
  }
}

async function unwrapRawVaultKeyBytes(
  secret: string,
  wrapped: VaultWrappedKey,
): Promise<Uint8Array> {
  const subtle = requireSubtle();
  if (!wrapped.salt_hex) {
    throw new Error(tGlobal('crypto.missingSalt'));
  }
  let iterations = PBKDF2_ITERATIONS;
  if (wrapped.kdf_params) {
    try {
      const parsed = JSON.parse(wrapped.kdf_params) as { iterations?: number };
      if (parsed.iterations && parsed.iterations > 0) iterations = parsed.iterations;
    } catch {
      /* fallback default */
    }
  }
  const salt = hexToBytes(wrapped.salt_hex);
  const combined = hexToBytes(wrapped.wrapped_key_hex);
  if (combined.length <= 12) {
    throw new Error(tGlobal('crypto.corruptEnvelope'));
  }
  const iv = combined.slice(0, 12);
  const ct = combined.slice(12);
  const kek = await deriveKek(secret, salt, iterations);

  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      kek,
      toArrayBuffer(ct),
    );
  } catch {
    throw new Error(tGlobal('crypto.wrongPassphraseOrRecovery'));
  }

  return new Uint8Array(plainBuf);
}

export async function unwrapVaultKey(secret: string, wrapped: VaultWrappedKey): Promise<CryptoKey> {
  const rawVk = await unwrapRawVaultKeyBytes(secret, wrapped);
  try {
    return await importNonExtractableVaultKey(rawVk);
  } finally {
    rawVk.fill(0);
  }
}

/**
 * 验证当前主密码或恢复密钥后，使用新主密码重新包装保险库主密钥（不重加密条目内容）。
 */
export async function rewrapVaultPassphrase(
  currentSecret: string,
  method: 'passphrase' | 'recovery',
  currentKeys: VaultWrappedKey[],
  newMasterPassphrase: string,
): Promise<VaultWrappedKey[]> {
  const target = currentKeys.find((k) => k.method === method);
  if (!target) {
    throw new Error(
      tGlobal(method === 'recovery' ? 'vunlock.missingEnvelopeRecovery' : 'vunlock.missingEnvelopePass'),
    );
  }
  const rawVk = await unwrapRawVaultKeyBytes(currentSecret, target);
  try {
    const nextPassKey = await wrapRawVaultKey(
      rawVk,
      newMasterPassphrase,
      'passphrase',
      crypto.randomUUID(),
    );
    const others = currentKeys.filter((k) => k.method !== 'passphrase');
    return [nextPassKey, ...others];
  } finally {
    rawVk.fill(0);
  }
}

export async function encryptVaultItem(
  vk: CryptoKey,
  id: string,
  version: number,
  payload: VaultItemPayload,
): Promise<{ ciphertext_hex: string; nonce_hex: string }> {
  const subtle = requireSubtle();
  const iv = randomBytes(12);
  const aad = new TextEncoder().encode(`vault-item:${id}:${version}`);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
      vk,
      toArrayBuffer(plain),
    ),
  );
  return {
    ciphertext_hex: bytesToHex(ct),
    nonce_hex: bytesToHex(iv),
  };
}

export async function decryptVaultItem(
  vk: CryptoKey,
  id: string,
  version: number,
  ciphertextHex: string,
  nonceHex: string,
): Promise<VaultItemPayload> {
  const subtle = requireSubtle();
  const iv = hexToBytes(nonceHex);
  const ct = hexToBytes(ciphertextHex);
  const aad = new TextEncoder().encode(`vault-item:${id}:${version}`);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
    vk,
    toArrayBuffer(ct),
  );
  const jsonText = new TextDecoder().decode(plainBuf);
  return JSON.parse(jsonText) as VaultItemPayload;
}

export async function decryptVaultRecord(
  vk: CryptoKey,
  rec: VaultItemRecord,
): Promise<VaultItemPayload> {
  return decryptVaultItem(vk, rec.id, rec.version, rec.ciphertext_hex, rec.nonce_hex);
}

export async function encryptNotePayload(
  vk: CryptoKey,
  noteId: string,
  version: number,
  payload: { title: string; body_md: string },
): Promise<{ ciphertext: string; enc_nonce: string }> {
  const subtle = requireSubtle();
  const iv = randomBytes(12);
  const aad = new TextEncoder().encode(`note:${noteId}:${version}`);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
      vk,
      toArrayBuffer(plain),
    ),
  );
  return {
    ciphertext: bytesToHex(ct),
    enc_nonce: bytesToHex(iv),
  };
}

export async function decryptNotePayload(
  vk: CryptoKey,
  noteId: string,
  version: number,
  ciphertextHex: string,
  nonceHex: string,
): Promise<{ title: string; body_md: string }> {
  const subtle = requireSubtle();
  const iv = hexToBytes(nonceHex);
  const ct = hexToBytes(ciphertextHex);
  const aad = new TextEncoder().encode(`note:${noteId}:${version}`);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
    vk,
    toArrayBuffer(ct),
  );
  return JSON.parse(new TextDecoder().decode(plainBuf)) as { title: string; body_md: string };
}

export async function encryptBinary(
  vk: CryptoKey,
  data: ArrayBuffer | Uint8Array,
): Promise<{ cipherBytes: Uint8Array; enc_nonce: string }> {
  const subtle = requireSubtle();
  const iv = randomBytes(12);
  const enc_nonce = bytesToHex(iv);
  const aad = new TextEncoder().encode(`attachment:${enc_nonce}`);
  const plain = data instanceof Uint8Array ? data : new Uint8Array(data);
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
      vk,
      toArrayBuffer(plain),
    ),
  );
  return { cipherBytes: ct, enc_nonce };
}

export async function decryptBinary(
  vk: CryptoKey,
  cipherBytes: ArrayBuffer | Uint8Array,
  nonceHex: string,
): Promise<Uint8Array> {
  const subtle = requireSubtle();
  const iv = hexToBytes(nonceHex);
  const aad = new TextEncoder().encode(`attachment:${nonceHex}`);
  const ct = cipherBytes instanceof Uint8Array ? cipherBytes : new Uint8Array(cipherBytes);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
    vk,
    toArrayBuffer(ct),
  );
  return new Uint8Array(plainBuf);
}

function decodeBase32(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(clean[i]);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export async function generateTotpCode(
  secretBase32: string,
): Promise<{ code: string; remainingSec: number }> {
  const subtle = requireSubtle();
  const secretBytes = decodeBase32(secretBase32);
  if (secretBytes.length === 0) {
    throw new Error(tGlobal('crypto.invalidTotpSecret'));
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const counter = Math.floor(nowSec / 30);
  const remainingSec = 30 - (nowSec % 30);

  const counterBuf = new ArrayBuffer(8);
  const view = new DataView(counterBuf);
  view.setUint32(0, Math.floor(counter / 0x1_0000_0000), false);
  view.setUint32(4, counter >>> 0, false);

  const hmacKey = await subtle.importKey(
    'raw',
    toArrayBuffer(secretBytes),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await subtle.sign('HMAC', hmacKey, counterBuf));
  const offset = sig[sig.length - 1] & 0x0f;
  const binary =
    ((sig[offset] & 0x7f) << 24) |
    ((sig[offset + 1] & 0xff) << 16) |
    ((sig[offset + 2] & 0xff) << 8) |
    (sig[offset + 3] & 0xff);
  const code = String(binary % 1_000_000).padStart(6, '0');
  return { code, remainingSec };
}

const WORD_LIST = [
  'otter', 'maple', 'sunny', 'river', 'cedar', 'lunar', 'amber', 'quiet',
  'ember', 'harbor', 'kyoto', 'pixel', 'falcon', 'meadow', 'tiger', 'glass',
  'noble', 'crisp', 'velvet', 'orbit', 'cobalt', 'willow', 'prism', 'granite',
];

export function generatePassword(opts: {
  length: number;
  digits: boolean;
  symbols: boolean;
  words: boolean;
}): string {
  const randInt = (max: number) => {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return a[0] % max;
  };
  if (opts.words) {
    const count = Math.max(3, Math.round(opts.length / 6));
    const parts = Array.from({ length: count }, () => WORD_LIST[randInt(WORD_LIST.length)]);
    return opts.digits ? `${parts.join('-')}-${randInt(90) + 10}` : parts.join('-');
  }
  let charset = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  if (opts.digits) charset += '23456789';
  if (opts.symbols) charset += '!@#$%^&*-_=+?';
  return Array.from({ length: opts.length }, () => charset[randInt(charset.length)]).join('');
}

export function calcPasswordStrength(pw: string): { score: number; label: string } {
  if (!pw) return { score: 0, label: tGlobal('crypto.strengthEmpty') };
  let score = 0;
  if (pw.length >= 10) score++;
  if (pw.length >= 16) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) && /[^a-zA-Z0-9]/.test(pw)) score++;
  const finalScore = Math.max(1, Math.min(4, score));
  const labels = [
    tGlobal('crypto.strengthWeak'),
    tGlobal('crypto.strengthFair'),
    tGlobal('crypto.strengthGood'),
    tGlobal('crypto.strengthStrong'),
    tGlobal('crypto.strengthVeryStrong'),
  ];
  return { score: finalScore, label: labels[finalScore] };
}
