import { HttpError } from './http.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function base64ToBytes(value) {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex) {
  if (hex.length % 2 !== 0) throw new Error('invalid hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function randomBytes(length = 32) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function randomToken(length = 32) {
  return bytesToHex(randomBytes(length));
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export function constantTimeEqual(a, b) {
  const left = encoder.encode(String(a));
  const right = encoder.encode(String(b));
  let diff = left.length ^ right.length;
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

// ---------- Admin password hashing (PBKDF2-SHA256) ----------

const PBKDF2_ITERATIONS = 100000;

export async function hashPassword(password, saltBase64) {
  const salt = saltBase64 ? base64ToBytes(saltBase64) : randomBytes(16);
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  );
  return { salt: bytesToBase64(salt), hash: bytesToBase64(new Uint8Array(bits)) };
}

export async function verifyPassword(password, saltBase64, expectedHash) {
  const { hash } = await hashPassword(password, saltBase64);
  return constantTimeEqual(hash, expectedHash);
}

// ---------- Account credential encryption (AES-256-GCM) ----------

const keyCache = new Map();
const CREDENTIAL_AAD = encoder.encode('agentscope-auto-login:credential:v1');

function decodeKey(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  let bytes;
  try {
    if (/^[0-9a-fA-F]{64}$/.test(value)) bytes = hexToBytes(value);
    else bytes = base64ToBytes(value);
  } catch {
    return null;
  }
  return bytes.length === 32 ? bytes : null;
}

export async function getCredentialsKey(env) {
  const raw = env?.CREDENTIALS_KEY;
  const bytes = decodeKey(raw);
  if (!bytes) return null;
  if (!keyCache.has(raw)) {
    keyCache.set(
      raw,
      crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']),
    );
  }
  return keyCache.get(raw);
}

export async function requireCredentialsKey(env) {
  const key = await getCredentialsKey(env);
  if (!key) {
    throw new HttpError(
      503,
      'encryption_key_missing',
      '服务端尚未配置凭据加密密钥 CREDENTIALS_KEY，请先完成密钥配置',
    );
  }
  return key;
}

export async function encryptCredential(plaintext, env) {
  const key = await requireCredentialsKey(env);
  const iv = randomBytes(12);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: CREDENTIAL_AAD },
    key,
    encoder.encode(plaintext),
  );
  return `v1.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipher))}`;
}

export async function decryptCredential(payload, env) {
  const key = await requireCredentialsKey(env);
  const parts = String(payload || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new Error('unsupported credential format');
  }
  const iv = base64ToBytes(parts[1]);
  const data = base64ToBytes(parts[2]);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: CREDENTIAL_AAD },
      key,
      data,
    );
    return decoder.decode(plain);
  } catch {
    throw new Error('credential decryption failed');
  }
}
