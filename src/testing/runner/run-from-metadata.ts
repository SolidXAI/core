import { runLegacy } from "./run-legacy";
import { runIndependent } from "./run-independent";
import type { RunnerOptions } from "./run-shared";

export { buildTestDataIndex } from "./run-shared";
export type { RunnerOptions } from "./run-shared";

export async function runFromMetadata(opts: RunnerOptions): Promise<void> {
  // Temporary escape hatch for suites that still pass values between scenarios (a resource saved by one scenario
  // and read by another). Set SOLIDX_TEST_RUNNER=legacy to keep the old model until the suite is migrated.
  if (process.env.SOLIDX_TEST_RUNNER === "legacy") return runLegacy(opts);
  return runIndependent(opts);
}
