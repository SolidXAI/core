/** Retries a failed scenario gets when the run does not say: a first run against a cold app often fails once. */
export const DEFAULT_RUN_RETRIES = 1;
export const MAX_RUN_RETRIES = 3;

/** The run's default scenario retries: `value` rounded and clamped to 0..3, or 1 when it is not a number. */
export function resolveRunRetries(value: unknown): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_RUN_RETRIES;
  return Math.min(MAX_RUN_RETRIES, Math.max(0, Math.round(n)));
}
