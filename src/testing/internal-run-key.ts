import { createHmac, timingSafeEqual } from 'crypto';

/** Header that carries the internal key on the server-to-server test-run routes (TestHub → core). */
export const INTERNAL_RUN_KEY_HEADER = 'x-solidx-internal-key';

/** Fixed label so the derived key is specific to this use and can be rotated by version if needed. */
const DERIVATION_LABEL = 'solidx:test-run:internal:v1';

/**
 * The shared secret that proves a test-run request comes from a trusted in-cluster caller (TestHub),
 * not an arbitrary client. `POST /test-runs` and `/test-runs/cancel` carry no user login, so without
 * this they are fully public and let anyone run scenarios that read stored secrets.
 *
 * Derived from `APP_ENCRYPTION_KEY`, which core and TestHub already share and which must be present for
 * secrets to work at all — so there is nothing extra to configure. The raw key is never sent, only this
 * one-way derived token. Returns null when `APP_ENCRYPTION_KEY` is not set, so callers fail closed.
 */
export function computeInternalRunKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const base = env.APP_ENCRYPTION_KEY;
  if (typeof base === 'string' && base.trim()) {
    return createHmac('sha256', base).update(DERIVATION_LABEL).digest('hex');
  }
  return null;
}

/** Constant-time check of a presented key against the expected one. False when either is absent. */
export function internalRunKeyValid(presented: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const expected = computeInternalRunKey(env);
  if (!expected || typeof presented !== 'string' || !presented) {
    return false;
  }
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
