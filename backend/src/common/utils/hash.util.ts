import { createHash } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { BCRYPT_SALT_ROUNDS } from '../constants/system.constant.js';

export async function hashPassword(plainText: string): Promise<string> {
  return bcrypt.hash(plainText, BCRYPT_SALT_ROUNDS);
}

export async function comparePassword(
  plainText: string,
  hashedValue: string,
): Promise<boolean> {
  return bcrypt.compare(plainText, hashedValue);
}

/**
 * Deterministic SHA-256 hex digest for high-entropy secrets such as refresh tokens
 * and kiosk API keys where direct indexed lookup is required.
 */
export function sha256Hex(rawValue: string): string {
  return createHash('sha256').update(rawValue).digest('hex');
}
