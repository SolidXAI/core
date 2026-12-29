import { computeInternalRunKey, internalRunKeyValid } from './internal-run-key';

describe('computeInternalRunKey', () => {
  it('derives a stable hex key from APP_ENCRYPTION_KEY', () => {
    const a = computeInternalRunKey({ APP_ENCRYPTION_KEY: 'enc' });
    const b = computeInternalRunKey({ APP_ENCRYPTION_KEY: 'enc' });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });

  it('is not the raw encryption key, and changes with it', () => {
    const a = computeInternalRunKey({ APP_ENCRYPTION_KEY: 'enc-1' });
    const b = computeInternalRunKey({ APP_ENCRYPTION_KEY: 'enc-2' });
    expect(a).not.toBe('enc-1');
    expect(a).not.toBe(b);
  });

  it('returns null when APP_ENCRYPTION_KEY is not set', () => {
    expect(computeInternalRunKey({})).toBeNull();
    expect(computeInternalRunKey({ APP_ENCRYPTION_KEY: '   ' })).toBeNull();
  });
});

describe('internalRunKeyValid', () => {
  const env = { APP_ENCRYPTION_KEY: 'enc' };
  const good = computeInternalRunKey(env)!;

  it('accepts the matching key', () => {
    expect(internalRunKeyValid(good, env)).toBe(true);
  });

  it('rejects a wrong, empty, missing or non-string key', () => {
    expect(internalRunKeyValid(good + 'x', env)).toBe(false);
    expect(internalRunKeyValid('', env)).toBe(false);
    expect(internalRunKeyValid(undefined, env)).toBe(false);
    expect(internalRunKeyValid(123 as unknown, env)).toBe(false);
  });

  it('rejects everything when no key is configured', () => {
    expect(internalRunKeyValid('anything', {})).toBe(false);
  });
});
