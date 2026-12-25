// ============================================================
// 短码生成
// 字母表去掉容易看错的 i l o 0 1：只剩 31 个字符（小写字母 23 + 数字 8）
// 9 位短码 → 31^9 ≈ 2.6e13 种组合，配合限流无法枚举
// 随机数走 crypto.randomInt（密码学安全、无偏）
// ============================================================

import { randomInt } from 'node:crypto';

export const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const CODE_LENGTH = 9;

/** 路径里的短码长什么样：4~32 位小写字母数字（实际生成为 9 位） */
export const CODE_RE = /^[a-z0-9]{4,32}$/;

/** 生成一个短码（默认 9 位） */
export function generateCode(length = CODE_LENGTH) {
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}
