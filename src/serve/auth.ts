import { createHash, timingSafeEqual } from 'node:crypto';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function isLoopbackAddress(address: string | undefined): boolean {
  return address !== undefined && LOOPBACK.has(address);
}

export function tokensEqual(a: string, b: string): boolean {
  // Hash first so lengths match and comparison time does not leak the token length.
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export interface AuthInput {
  /** Remote socket address of the connection. */
  remoteAddress: string | undefined;
  /** `?token=` value presented by the client, if any. */
  token: string | null | undefined;
  /** The server's configured `--operator-token`, if any. */
  operatorToken: string | null | undefined;
}

/**
 * Pure operator decision: loopback connections are operators; anyone else needs a
 * `token` equal to the (non-empty) configured operator token. Everyone else is a viewer.
 */
export function isOperator({ remoteAddress, token, operatorToken }: AuthInput): boolean {
  if (isLoopbackAddress(remoteAddress)) return true;
  if (!operatorToken || typeof token !== 'string') return false;
  return tokensEqual(token, operatorToken);
}
