// Purpose: mobile scenarios on the independent runner (MR3): a clean start, the setup chain and ready check in the one app
// session, the retry of a failed chain, blocking, teardown order and the iPhone preflight. Uses the fake Appium driver.

import { FakeClock, FakeDriver, FakeElement } from "../adapters/mobile/fake-driver";
import type { MobileAdapterOptions } from "../adapters/mobile/mobile.types";
import type { ScenarioSpec, SetupSpec } from "../contracts/testing-metadata.types";
import { RecordingReporter } from "./recording-reporter";
import { orderForRun } from "./run-order";
import { runFromMetadata } from "./run-from-metadata";

/** One ordered log of what the run did, to assert on sequences. */
class Events extends RecordingReporter {
  readonly log: string[] = [];
  started?: { order?: string; shuffleSeed?: string; scenarioIds: string[] };
  setupStarts: Array<{ setupId: string; attempt: number; forScenarioId: string }> = [];
  setupEndsFull: Array<{ setupId: string; attempt: number; ok: boolean; reused: boolean; forScenarioId: string; durationMs: number }> = [];
  teardownEndsFull: Array<{ setupId: string; ok: boolean }> = [];
  onRunStart(args: { order?: string; shuffleSeed?: string; scenarioIds: string[] }) {
    this.started = args;
  }
  onSetupStart(args: { setupId: string; attempt: number; forScenarioId: string }) {
    this.setupStarts.push(args);
  }
  onSetupEnd(args: any) {
    super.onSetupEnd(args);
    this.setupEndsFull.push(args);
  }
  onScenarioStart(scenario?: ScenarioSpec) {
    this.log.push(`start:${scenario?.id}`);
  }
  onStepEnd(args?: any) {
    super.onStepEnd(args);
    if (args) this.log.push(`${args.setup ?? "step"}:${args.scenarioId}:${args.step.op}${args.ok === false ? ":FAILED" : ""}`);
  }
  onTeardownEnd(args: { setupId: string; ok: boolean }) {
    super.onTeardownEnd(args);
    this.teardownEndsFull.push(args);
    this.log.push(`teardown-end:${args.setupId}`);
  }
}

function mobileOptions(driver: FakeDriver, extra: Partial<MobileAdapterOptions> = {}) {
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
    ...extra,
  };
  return { options, factory };
}

const scripts = (driver: FakeDriver) => driver.callsTo("execute").map((call) => String(call.args[0]));
const clicks = (element: FakeElement) => element.calls.filter((call) => call === "click").length;
const loc = (value: string, extra: Record<string, unknown> = {}) => ({ locator: { by: "accessibilityId", value }, ...extra });
const tap = (name: string, extra: Record<string, unknown> = {}) => ({ and: { op: "mobile.tap", with: loc(name, extra) } });
const sees = (name: string, extra: Record<string, unknown> = {}) => ({ then: { op: "mobile.expectVisible", with: loc(name, extra) } });
const launch = (clearData?: boolean) => ({ given: { op: "mobile.launch", with: clearData ? { clearData: true } : {} } });
const log = (message: string) => ({ op: "util.log", with: { message } });

const mobileSetup = (id: string, extra: Partial<SetupSpec> = {}): SetupSpec => ({
  id,
  name: id,
  type: "mobile",
  steps: [tap(`${id}-button`)],
  ready: [sees(`${id}-ready`, { timeoutMs: 100 })],
  ...extra,
});
const mobileScenario = (id: string, extra: Partial<ScenarioSpec> = {}): ScenarioSpec => ({
  id,
  type: "mobile",
  steps: [launch(), tap("Save")],
  ...extra,
});

function device(...names: string[]) {
  const driver = new FakeDriver();
  const elements: Record<string, FakeElement> = {};
  for (const name of ["Save", ...names]) elements[name] = driver.add(`~${name}`, new FakeElement())[0];
  return { driver, elements };
}

describe("runIndependent with mobile scenarios", () => {
  let consoleLog: jest.SpyInstance;
  beforeEach(() => {
    consoleLog = jest.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => consoleLog.mockRestore());

  it("runs a scenario alone on an Android emulator: clean start, then the scenario, on one session", async () => {
    const { driver, elements } = device();
    const { options, factory } = mobileOptions(driver);
    const reporter = new Events();
    const first = mobileScenario("alone", { steps: [launch(true), tap("Save")] });

    await runFromMetadata({ scenarios: [first, mobileScenario("second")], mobile: options, reporter });

    expect(factory).toHaveBeenCalledTimes(1);
    // Each scenario's clean start cleared the data; the scenario's own leading clear was turned into a plain launch.
    expect(scripts(driver).filter((s) => s === "mobile: clearApp")).toHaveLength(2);
    expect(reporter.log.slice(0, 5)).toEqual([
      "reset:alone:mobile.launch",
      "start:alone",
      "step:alone:mobile.launch",
      "step:alone:mobile.tap",
      "reset:second:mobile.launch",
    ]);
    expect(clicks(elements.Save)).toBe(2);
    expect(reporter.runEnd).toMatchObject({ ok: true, total: 2, passed: 2, failed: 0 });
    expect(driver.callsTo("deleteSession")).toHaveLength(1);
  });

  it("runs the setup chain, root first, then the ready check, then the scenario", async () => {
    const { driver, elements } = device("base-button", "auth-button", "auth-ready");
    const { options } = mobileOptions(driver);
    const reporter = new Events();

    await runFromMetadata({
      setups: [mobileSetup("base", { ready: [sees("base-ready", { timeoutMs: 100 })] }), mobileSetup("auth", { from: "base" })],
      scenarios: [mobileScenario("uses-auth", { restoreFrom: "auth" })],
      mobile: options,
      reporter,
    });

    expect(reporter.log).toEqual([
      "reset:uses-auth:mobile.launch",
      "setup:setup:base:mobile.tap",
      "setup:setup:auth:mobile.tap",
      "ready:uses-auth:mobile.expectVisible",
      "start:uses-auth",
      "step:uses-auth:mobile.launch",
      "step:uses-auth:mobile.tap",
    ]);
    expect(clicks(elements["base-button"])).toBe(1);
    expect(reporter.setupEnds.map((e) => [e.setupId, e.ok, e.reused])).toEqual([
      ["base", true, false],
      ["auth", true, false],
    ]);
    expect(reporter.scenarioSetups["uses-auth"]).toMatchObject({ id: "auth", reused: false, readyCheck: "passed" });
    expect(reporter.runEnd).toMatchObject({ ok: true, passed: 1 });
  });

  it("rebuilds the chain for every consumer: setups are not cached", async () => {
    const { driver, elements } = device("auth-button", "auth-ready");
    const { options } = mobileOptions(driver);
    await runFromMetadata({
      setups: [mobileSetup("auth")],
      scenarios: [mobileScenario("one", { restoreFrom: "auth" }), mobileScenario("two", { restoreFrom: "auth" })],
      mobile: options,
      reporter: new Events(),
    });
    expect(clicks(elements["auth-button"])).toBe(2);
    expect(scripts(driver).filter((s) => s === "mobile: clearApp")).toHaveLength(2);
  });

  it("retries a failed chain once from a clean start, and then passes", async () => {
    const { driver, elements } = device("auth-button");
    const ready = driver.add("~auth-ready", new FakeElement({ displayed: false }))[0];
    // The second clean start brings the app to a state where the ready check passes.
    const execute = driver.execute.bind(driver);
    let clears = 0;
    driver.execute = async (script: string, ...rest: any[]) => {
      if (script === "mobile: clearApp" && (clears += 1) === 2) ready.displayed = true;
      return execute(script, ...rest);
    };
    const { options } = mobileOptions(driver);
    const reporter = new Events();

    await runFromMetadata({
      setups: [mobileSetup("auth")],
      scenarios: [mobileScenario("consumer", { restoreFrom: "auth" })],
      mobile: options,
      reporter,
    });

    expect(clears).toBe(2);
    expect(clicks(elements["auth-button"])).toBe(2);
    expect(reporter.setupEnds.map((e) => [e.attempt, e.ok])).toEqual([[1, false], [2, true]]);
    expect(reporter.log.filter((l) => l.startsWith("ready:"))).toEqual([
      "ready:consumer:mobile.expectVisible:FAILED",
      "ready:consumer:mobile.expectVisible",
    ]);
    expect(reporter.scenarioSetups.consumer).toMatchObject({ readyCheck: "retried" });
    expect(reporter.runEnd).toMatchObject({ ok: true, passed: 1, blocked: 0 });
  });

  it("blocks only the consumers when the chain fails twice, and another scenario still passes", async () => {
    const { driver } = device("auth-button");
    const { options } = mobileOptions(driver);
    const reporter = new Events();

    await expect(
      runFromMetadata({
        setups: [mobileSetup("auth")], // its ready element never shows
        scenarios: [mobileScenario("c1", { restoreFrom: "auth" }), mobileScenario("c2", { restoreFrom: "auth" }), mobileScenario("independent")],
        mobile: options,
        reporter,
        failFast: false,
      }),
    ).rejects.toThrow("2 scenarios were blocked");

    expect(reporter.blocked.map((b) => [b.id, b.blockedBy.kind])).toEqual([["c1", "setup"], ["c2", "setup"]]);
    expect(reporter.scenarioEnds).toEqual([{ id: "independent", ok: true }]);
    expect(reporter.runEnd).toMatchObject({ ok: false, total: 3, passed: 1, failed: 0, blocked: 2 });
    // Two attempts for each consumer, each from a clean start.
    expect(scripts(driver).filter((s) => s === "mobile: clearApp")).toHaveLength(5);
  });

  describe("a setup that fails right after a clean start (DM5)", () => {
    const failingFirstStep = { steps: [tap("missing-button", { timeoutMs: 100 })] };

    it("says the app was still signed in when the first step fails but the ready check passes", async () => {
      const { driver } = device("auth-ready");
      const { options } = mobileOptions(driver);
      const reporter = new Events();
      await expect(
        runFromMetadata({
          setups: [mobileSetup("auth", failingFirstStep)],
          scenarios: [mobileScenario("c1", { restoreFrom: "auth" })],
          mobile: options,
          reporter,
          failFast: false,
        }),
      ).rejects.toThrow("blocked");
      const message = String((reporter.blocked[0].blockedBy as { error?: string }).error);
      expect(message).toContain('Setup "auth" failed: the app was still signed in after a clean start');
      expect(message).not.toContain("\n");
      // An ordinary setup failure: retried once from a clean start, then the consumer is blocked.
      expect(reporter.setupEnds.map((e) => [e.attempt, e.ok])).toEqual([[1, false], [2, false]]);
      expect(scripts(driver).filter((s) => s === "mobile: clearApp")).toHaveLength(2);
    });

    it("keeps the step's own error when the ready check fails too", async () => {
      const { driver } = device();
      const { options } = mobileOptions(driver);
      const reporter = new Events();
      await expect(
        runFromMetadata({
          setups: [mobileSetup("auth", failingFirstStep)],
          scenarios: [mobileScenario("c1", { restoreFrom: "auth" })],
          mobile: options,
          reporter,
          failFast: false,
        }),
      ).rejects.toThrow("blocked");
      const message = String((reporter.blocked[0].blockedBy as { error?: string }).error);
      expect(message).toContain('Setup "auth" failed:');
      expect(message).toContain("missing-button");
      expect(message).not.toContain("still signed in");
    });

    it("does not apply to a later setup in the chain", async () => {
      const { driver } = device("base-button", "auth-ready");
      const { options } = mobileOptions(driver);
      const reporter = new Events();
      await expect(
        runFromMetadata({
          setups: [mobileSetup("base"), mobileSetup("auth", { from: "base", ...failingFirstStep })],
          scenarios: [mobileScenario("c1", { restoreFrom: "auth" })],
          mobile: options,
          reporter,
          failFast: false,
        }),
      ).rejects.toThrow("blocked");
      const message = JSON.stringify(reporter.blocked);
      expect(message).not.toContain("still signed in");
      expect(message).toContain("missing-button");
    });

    it("does not apply when a later step of the first setup fails, even if the ready check passes", async () => {
      const { driver } = device("auth-ready", "first-button");
      const { options } = mobileOptions(driver);
      const reporter = new Events();
      await expect(
        runFromMetadata({
          setups: [mobileSetup("auth", { steps: [tap("first-button"), tap("missing-button", { timeoutMs: 100 })] })],
          scenarios: [mobileScenario("c1", { restoreFrom: "auth" })],
          mobile: options,
          reporter,
          failFast: false,
        }),
      ).rejects.toThrow("blocked");
      const message = JSON.stringify(reporter.blocked);
      expect(message).not.toContain("still signed in");
      expect(message).toContain("missing-button");
    });
  });

  it("tears a setup chain down right after its consumer, children first", async () => {
    const { driver } = device("base-button", "auth-button", "auth-ready");
    const { options } = mobileOptions(driver);
    const reporter = new Events();

    await runFromMetadata({
      setups: [
        mobileSetup("base", { ready: [sees("Save", { timeoutMs: 100 })], teardown: [log("undo-base")] }),
        mobileSetup("auth", { from: "base", teardown: [log("undo-auth")] }),
      ],
      scenarios: [mobileScenario("first", { restoreFrom: "auth" }), mobileScenario("second")],
      mobile: options,
      reporter,
    });

    const teardowns = reporter.log.filter((l) => l.startsWith("teardown"));
    expect(teardowns).toEqual(["teardown:setup:auth:util.log", "teardown-end:auth", "teardown:setup:base:util.log", "teardown-end:base"]);
    // All of it before the next scenario starts, and after the consumer's own steps.
    const at = (entry: string) => reporter.log.indexOf(entry);
    expect(at("step:first:mobile.tap")).toBeLessThan(at("teardown:setup:auth:util.log"));
    expect(at("teardown-end:base")).toBeLessThan(at("start:second"));
  });

  it("restarts from a clean start, chain included, when a scenario retries", async () => {
    const { driver, elements } = device("auth-button", "auth-ready");
    const late = driver.add("~Late", new FakeElement({ displayed: false }))[0];
    const execute = driver.execute.bind(driver);
    let clears = 0;
    driver.execute = async (script: string, ...rest: any[]) => {
      if (script === "mobile: clearApp" && (clears += 1) === 2) late.displayed = true;
      return execute(script, ...rest);
    };
    const { options } = mobileOptions(driver);
    const scenario = mobileScenario("flaky", { restoreFrom: "auth", retries: 1, steps: [launch(), tap("Late", { timeoutMs: 100 })] });

    await runFromMetadata({ setups: [mobileSetup("auth")], scenarios: [scenario], mobile: options, reporter: new Events() });

    expect(clears).toBe(2);
    expect(clicks(elements["auth-button"])).toBe(2);
    expect(clicks(late)).toBe(1);
  });

  it("counts a scenario as failed, not blocked, when its chain fails twice before a retry", async () => {
    const { driver, elements } = device("auth-button", "auth-ready");
    driver.add("~Late", new FakeElement({ displayed: false }));
    const execute = driver.execute.bind(driver);
    let clears = 0;
    driver.execute = async (script: string, ...rest: any[]) => {
      // the first clean start (and chain) works; from the retry on the ready element is gone
      if (script === "mobile: clearApp" && (clears += 1) === 2) elements["auth-ready"].displayed = false;
      return execute(script, ...rest);
    };
    const { options } = mobileOptions(driver);
    const reporter = new Events();
    const scenario = mobileScenario("flaky", { restoreFrom: "auth", retries: 1, steps: [launch(), tap("Late", { timeoutMs: 100 })] });

    await expect(
      runFromMetadata({ setups: [mobileSetup("auth")], scenarios: [scenario], mobile: options, reporter, failFast: false }),
    ).rejects.toThrow();

    expect(reporter.blocked).toEqual([]);
    expect(reporter.runEnd).toMatchObject({ ok: false, total: 1, passed: 0, failed: 1, blocked: 0 });
  });

  it("fails the run before starting a session when there are no mobile options, and still reports run.end", async () => {
    const reporter = new Events();
    await expect(runFromMetadata({ scenarios: [mobileScenario("m")], reporter })).rejects.toThrow(
      'Scenario "m" is a mobile scenario but the run has no mobile options',
    );
    expect(reporter.runEnd).toMatchObject({ ok: false });
    expect(reporter.scenarioEnds).toEqual([]);
  });

  it("keeps the device recording when the run asks to keep every video, and attaches the log of a failure", async () => {
    const { driver } = device();
    const { options } = mobileOptions(driver);
    const reporter = new Events();
    await runFromMetadata({ scenarios: [mobileScenario("m")], mobile: options, reporter, keepVideo: "always" });
    expect(reporter.runArtifacts.map((a) => a.name)).toEqual(["run.mp4"]);

    const failing = new Events();
    await expect(
      runFromMetadata({ scenarios: [mobileScenario("bad", { steps: [{ op: "mobile.tap", with: loc("Missing", { timeoutMs: 100 }) }] })], mobile: mobileOptions(device().driver).options, reporter: failing }),
    ).rejects.toThrow("No element matches");
    expect(failing.runEnd).toMatchObject({ ok: false, failed: 1 });
    expect(failing.runArtifacts.map((a) => a.name)).toEqual(["run.mp4", "run-timeline.json"]);
  });

  describe("order and shuffle (MR5)", () => {
    const ids = ["m1", "m2", "m3", "m4", "m5", "m6"];
    const startsOf = (reporter: Events) => reporter.log.filter((l) => l.startsWith("start:")).map((l) => l.slice(6));
    const six = () => ids.map((id) => mobileScenario(id, { restoreFrom: "auth" }));
    const SEED = "mobile-seed";

    it("runs a mobile file in file order by default and with order: file", async () => {
      for (const extra of [{}, { order: "file" as const }]) {
        const { driver } = device("auth-button", "auth-ready");
        const reporter = new Events();
        await runFromMetadata({ setups: [mobileSetup("auth")], scenarios: six(), mobile: mobileOptions(driver).options, reporter, ...extra });
        expect(startsOf(reporter)).toEqual(ids);
      }
    });

    it("shuffles a mobile file with the seed, the same way every time, and rebuilds the chain for each consumer", async () => {
      const expected = orderForRun(six(), { order: "shuffle", shuffleSeed: SEED }).ordered.map((s) => s.id);
      expect(expected).not.toEqual(ids);
      const runs: string[][] = [];
      for (let i = 0; i < 2; i++) {
        const { driver, elements } = device("auth-button", "auth-ready");
        const reporter = new Events();
        await runFromMetadata({ setups: [mobileSetup("auth")], scenarios: six(), mobile: mobileOptions(driver).options, reporter, order: "shuffle", shuffleSeed: SEED });
        runs.push(startsOf(reporter));
        expect(reporter.started).toMatchObject({ order: "shuffle", shuffleSeed: SEED, scenarioIds: expected });
        // Whatever the order, each consumer got a clean start and the whole chain.
        expect(clicks(elements["auth-button"])).toBe(6);
        expect(scripts(driver).filter((s) => s === "mobile: clearApp")).toHaveLength(6);
        expect(reporter.setupEnds.map((e) => [e.setupId, e.ok, e.attempt])).toEqual(ids.map(() => ["auth", true, 1]));
      }
      expect(runs).toEqual([expected, expected]);
    });

    it("keeps dependsOn a skip rule: a failed dependency blocks its dependent, which is never pulled in on its own", async () => {
      const { driver } = device();
      const reporter = new Events();
      const scenarios = [
        mobileScenario("gate", { steps: [{ op: "mobile.tap", with: loc("Missing", { timeoutMs: 100 }) }] }),
        mobileScenario("child", { dependsOn: ["gate"] }),
        mobileScenario("other"),
      ];
      await expect(
        runFromMetadata({ scenarios, mobile: mobileOptions(driver).options, reporter, failFast: false }),
      ).rejects.toThrow();
      expect(startsOf(reporter)).toEqual(["gate", "other"]);
      expect(reporter.blocked).toEqual([{ id: "child", blockedBy: { kind: "gate", id: "gate" } }]);
      expect(reporter.runEnd).toMatchObject({ total: 3, passed: 1, failed: 1, blocked: 1 });
    });

    it("moves a gate ahead of its dependent in a shuffle, and does not run a dependent whose gate is outside the run", async () => {
      // Whatever the shuffle does, only gatesFirst moves things: the gate runs before the child, and the child still runs
      // when the gate is not selected.
      for (const seed of ["a", "b", "c", "d", "e"]) {
        const { driver } = device();
        const reporter = new Events();
        await runFromMetadata({
          scenarios: [mobileScenario("child", { dependsOn: ["gate"] }), mobileScenario("x"), mobileScenario("gate"), mobileScenario("y")],
          mobile: mobileOptions(driver).options,
          reporter,
          order: "shuffle",
          shuffleSeed: seed,
        });
        const order = startsOf(reporter);
        expect(order.indexOf("gate")).toBeLessThan(order.indexOf("child"));
        expect([...order].sort()).toEqual(["child", "gate", "x", "y"]);
      }
      const { driver } = device();
      const reporter = new Events();
      await runFromMetadata({
        scenarios: [mobileScenario("child", { dependsOn: ["gate"] }), mobileScenario("gate")],
        scenarioIds: ["child"],
        mobile: mobileOptions(driver).options,
        reporter,
      });
      expect(startsOf(reporter)).toEqual(["child"]);
    });

    it("runs a mixed file: a non-mobile scenario takes no device session, and the mobile ones still clean-start", async () => {
      const { driver, elements } = device("auth-button", "auth-ready");
      const reporter = new Events();
      const api: ScenarioSpec = { id: "api-one", type: "api", steps: [{ given: log("hello") }] } as ScenarioSpec;
      await runFromMetadata({
        setups: [mobileSetup("auth")],
        scenarios: [mobileScenario("m1", { restoreFrom: "auth" }), api, mobileScenario("m2", { restoreFrom: "auth" })],
        mobile: mobileOptions(driver).options,
        reporter,
        order: "shuffle",
        shuffleSeed: "mix",
      });
      expect([...startsOf(reporter)].sort()).toEqual(["api-one", "m1", "m2"]);
      expect(clicks(elements["auth-button"])).toBe(2);
      expect(reporter.runEnd).toMatchObject({ ok: true, total: 3, passed: 3 });
      expect(driver.callsTo("deleteSession")).toHaveLength(1);
    });
  });

  describe("setup events and artifacts for a failing mobile setup (MR5)", () => {
    it("reports a failed ready check as a failed setup attempt, with the device log filed under the setup", async () => {
      const { driver } = device("auth-button"); // auth-ready never shows
      driver.getLogs = async () => [{ level: "ALL", message: "10-09 09:49:37.434   363  3815 E AndroidRuntime: boom" }];
      const { options } = mobileOptions(driver);
      const reporter = new Events();
      await expect(
        runFromMetadata({ setups: [mobileSetup("auth")], scenarios: [mobileScenario("c1", { restoreFrom: "auth" })], mobile: options, reporter, failFast: false }),
      ).rejects.toThrow("blocked");

      expect(reporter.setupEnds.map((e) => [e.setupId, e.attempt, e.ok])).toEqual([["auth", 1, false], ["auth", 2, false]]);
      expect((reporter.blocked[0].blockedBy as { error?: string }).error).toContain('Setup "auth" is not ready:');
      // The log goes to the setup's row, not to the consumer (whose scenario never started).
      expect(reporter.attachments.filter((a) => a.name === "console.json").map((a) => a.scenarioId)).toEqual(["setup:auth", "setup:auth"]);
      // The run video is kept because the run failed, so Test Hub can show it for the blocked scenario.
      expect(reporter.runArtifacts.map((a) => a.name)).toEqual(["run.mp4", "run-timeline.json"]);
    });

    it("attaches the device log when the clean start of the root setup fails", async () => {
      const { driver } = device("auth-button", "auth-ready");
      driver.getLogs = async () => [{ level: "ALL", message: "10-09 09:49:37.434   363  3815 E AndroidRuntime: boom" }];
      const execute = driver.execute.bind(driver);
      driver.execute = async (script: string, ...rest: any[]) => {
        if (script === "mobile: clearApp") throw new Error("device offline");
        return execute(script, ...rest);
      };
      const { options } = mobileOptions(driver);
      const reporter = new Events();
      await expect(
        runFromMetadata({ setups: [mobileSetup("auth")], scenarios: [mobileScenario("c1", { restoreFrom: "auth" })], mobile: options, reporter, failFast: false }),
      ).rejects.toThrow("blocked");
      expect(reporter.setupEnds.map((e) => [e.attempt, e.ok])).toEqual([[1, false], [2, false]]);
      expect(reporter.attachments.some((a) => a.scenarioId === "setup:auth" && a.name === "console.json")).toBe(true);
    });

    it("reports setup start, end and teardown with a forScenarioId for every consumer", async () => {
      const { driver } = device("auth-button", "auth-ready");
      const reporter = new Events();
      await runFromMetadata({
        setups: [mobileSetup("auth", { teardown: [log("undo")] })],
        scenarios: [mobileScenario("one", { restoreFrom: "auth" }), mobileScenario("two", { restoreFrom: "auth" })],
        mobile: mobileOptions(driver).options,
        reporter,
      });
      expect(reporter.setupStarts.map((a) => [a.setupId, a.attempt, a.forScenarioId])).toEqual([["auth", 1, "one"], ["auth", 1, "two"]]);
      expect(reporter.setupEndsFull.map((a) => [a.setupId, a.attempt, a.ok, a.reused, a.forScenarioId])).toEqual([
        ["auth", 1, true, false, "one"],
        ["auth", 1, true, false, "two"],
      ]);
      expect(reporter.setupEndsFull.every((a) => typeof a.durationMs === "number")).toBe(true);
      expect(reporter.teardownEndsFull.map((a) => [a.setupId, a.ok])).toEqual([["auth", true], ["auth", true]]);
    });
  });

  describe("on an iPhone with no build to reinstall", () => {
    const resetApp: ScenarioSpec = { id: "reset-app", type: "mobile", reset: true, steps: [launch(), sees("login screen")] };

    function iphone() {
      const { driver } = device("login screen");
      const { options } = mobileOptions(driver, { platformName: "iOS" });
      return { driver, options, reporter: new Events() };
    }

    it("fails the run before anything starts when the file has no reset scenario", async () => {
      const { driver, options, reporter } = iphone();
      await expect(runFromMetadata({ scenarios: [mobileScenario("s")], mobile: options, reporter })).rejects.toThrow(
        "no build to reinstall on this iOS device and the file has no reset scenario",
      );
      expect(driver.calls).toEqual([]);
      expect(reporter.runEnd).toMatchObject({ ok: false });
      expect(reporter.scenarioEnds).toEqual([]);
    });

    it("starts clean through the reset scenario, which is not counted as a scenario", async () => {
      const { driver, options, reporter } = iphone();
      await runFromMetadata({ scenarios: [resetApp, mobileScenario("s", { steps: [launch(true), tap("Save")] })], mobile: options, reporter });

      expect(scripts(driver).some((s) => /clearApp|removeApp|installApp/.test(s))).toBe(false);
      expect(reporter.log.slice(0, 4)).toEqual([
        "reset:s:mobile.launch",
        "reset:reset-app:mobile.launch",
        "reset:reset-app:mobile.expectVisible",
        "start:s",
      ]);
      expect(reporter.runEnd).toMatchObject({ ok: true, total: 1, passed: 1 });
    });
  });
});
