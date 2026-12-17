import { FakeClock, FakeDriver, FakeElement } from "../adapters/mobile/fake-driver";
import { MobileAdapter } from "../adapters/mobile/mobile-adapter";
import type { MobileAdapterOptions } from "../adapters/mobile/mobile.types";
import type { ScenarioSpec } from "../contracts/testing-metadata.types";
import { RecordingReporter } from "./recording-reporter";
import { runFromMetadata } from "./run-from-metadata";

function mobileOptions(driver: FakeDriver) {
  const factory = jest.fn(async () => driver);
  const options: MobileAdapterOptions = {
    appiumUrl: "http://localhost:4723",
    udid: "emulator-5554",
    appSource: "installed",
    appPackage: "com.acme.app",
    appActivity: ".MainActivity",
    capture: { console: true },
    driverFactory: factory,
    clock: new FakeClock(),
  };
  return { options, factory };
}

const save = { by: "accessibilityId", value: "Save" };
const passing: ScenarioSpec = {
  id: "mobile-pass",
  type: "mobile",
  steps: [{ given: { op: "mobile.launch", with: { clearData: true } } }, { when: { op: "mobile.tap", with: { locator: save } } }],
};
const failing: ScenarioSpec = {
  id: "mobile-fail",
  type: "mobile",
  steps: [{ op: "mobile.tap", with: { locator: { by: "accessibilityId", value: "Missing" }, timeoutMs: 1000 } }],
};

// MR2: mobile scenarios now route to runIndependent, which does not execute them until MR3. The execution, session-mode,
// reset-scenario, restore-probe, heal, optional-step, recording and clean-start cases were removed here; MR7 rewrites this file.
describe("runFromMetadata with mobile scenarios", () => {
  it("never starts a mobile session for a run without mobile scenarios", async () => {
    const driver = new FakeDriver();
    const { options, factory } = mobileOptions(driver);
    const apiOnly: ScenarioSpec = { id: "api-only", type: "api", steps: [{ op: "util.log", with: { message: "hello" } }] };
    const reporter = new RecordingReporter();
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await runFromMetadata({ scenarios: [apiOnly], mobile: options, reporter });
    } finally {
      log.mockRestore();
    }
    expect(factory).not.toHaveBeenCalled();
    expect(reporter.runEnd).toMatchObject({ ok: true, passed: 1 });
  });
});
