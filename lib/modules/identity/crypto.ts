// lib/modules/identity/crypto.ts
// 口令哈希：node:crypto scrypt，输出单列 PHC 字符串 scrypt$N$r$p$saltB64$hashB64。
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEYLEN = 64;
// verifyPassword 的 PHC 参数边界（拒绝越界输入，避免 scryptSync 抛错或异常耗时）。
const SCRYPT_MIN_N = 16384; // 2^14
const SCRYPT_MAX_N = 131072; // 2^17
const SCRYPT_MIN_R = 1;
const SCRYPT_MAX_R = 16;
const SCRYPT_MIN_P = 1;
const SCRYPT_MAX_P = 4;
const SALT_MIN_BYTES = 16;
const SALT_MAX_BYTES = 64;

export function hashPassword(plain: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(plain: string, phc: string): boolean {
  const parts = phc.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  // 参数边界：拒绝构造出的非法 PHC，避免 scryptSync 抛错或异常耗时。
  if (!isPowerOfTwo(n) || n < SCRYPT_MIN_N || n > SCRYPT_MAX_N) return false;
  if (r < SCRYPT_MIN_R || r > SCRYPT_MAX_R) return false;
  if (p < SCRYPT_MIN_P || p > SCRYPT_MAX_P) return false;
  const salt = Buffer.from(parts[4], "base64");
  const expected = Buffer.from(parts[5], "base64");
  if (salt.length < SALT_MIN_BYTES || salt.length > SALT_MAX_BYTES) return false;
  // 派生密钥长度固定为 KEYLEN（64，落在 32..128 合理区间）；必须等长，否则 timingSafeEqual 抛错。
  if (expected.length !== KEYLEN) return false;
  const actual = scryptSync(plain, salt, KEYLEN, { N: n, r, p });
  return timingSafeEqual(actual, expected);
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}
