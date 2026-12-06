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

/** Hostnames a loopback-only operator may use to reach the server (defeats DNS rebinding). */
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** True when the `Host` header names this machine locally (any port). */
export function isLocalHostHeader(host: string | null | undefined): boolean {
  if (typeof host !== 'string' || host === '') return false;
  try {
    return LOCAL_HOSTNAMES.has(new URL(`http://${host}`).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export interface AuthInput {
  /** The request's `Host` header. Loopback-only authority additionally requires a local name. */
  host?: string | null;
  /** Remote socket address of the connection. */
  remoteAddress: string | undefined;
  /** `?token=` value presented by the client, if any. */
  token: string | null | undefined;
  /** The server's configured `--operator-token`, if any. */
  operatorToken: string | null | undefined;
}

/**
 * Pure operator decision. A valid `token` makes anyone an operator, whatever the Host.
 * Otherwise loopback connections are operators only when the Host header names a local
 * hostname (a rebound DNS name such as evil.example reaches loopback but is not trusted).
 */
export function isOperator({ remoteAddress, host, token, operatorToken }: AuthInput): boolean {
  if (operatorToken && typeof token === 'string' && tokensEqual(token, operatorToken)) return true;
  return isLoopbackAddress(remoteAddress) && isLocalHostHeader(host);
}
