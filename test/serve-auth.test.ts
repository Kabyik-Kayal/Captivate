import { describe, expect, it } from 'vitest';
import { isOperator, tokensEqual } from '../src/serve/auth.js';

const LAN = '192.168.1.20';

describe('isOperator', () => {
  it('allows every loopback form without a token', () => {
    for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      expect(isOperator({ remoteAddress, token: null, operatorToken: undefined })).toBe(true);
    }
  });
  it('denies a LAN address with no token or no configured token', () => {
    expect(isOperator({ remoteAddress: LAN, token: null, operatorToken: undefined })).toBe(false);
    expect(isOperator({ remoteAddress: LAN, token: 'x', operatorToken: undefined })).toBe(false);
    expect(isOperator({ remoteAddress: LAN, token: null, operatorToken: 'secret' })).toBe(false);
  });
  it('allows a LAN address with the correct token', () => {
    expect(isOperator({ remoteAddress: LAN, token: 'secret', operatorToken: 'secret' })).toBe(true);
  });
  it('denies a wrong token, and an empty token never matches an empty config', () => {
    expect(isOperator({ remoteAddress: LAN, token: 'nope', operatorToken: 'secret' })).toBe(false);
    expect(isOperator({ remoteAddress: LAN, token: '', operatorToken: '' })).toBe(false);
  });
  it('does not treat look-alike addresses as loopback', () => {
    for (const remoteAddress of ['127.0.0.2', '::ffff:10.0.0.1', undefined, '1127.0.0.1']) {
      expect(isOperator({ remoteAddress, token: null, operatorToken: undefined })).toBe(false);
    }
  });
});

describe('tokensEqual', () => {
  it('compares by value regardless of length', () => {
    expect(tokensEqual('secret', 'secret')).toBe(true);
    expect(tokensEqual('secret', 'secreT')).toBe(false);
    expect(tokensEqual('secret', 'secret2')).toBe(false);
    expect(tokensEqual('', 'x')).toBe(false);
  });
});
