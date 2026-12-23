// Purpose: mobile scenarios through the public entry `runFromMetadata` (MR7). One compact matrix runs on every target with
// the fake Appium driver: an Android emulator, an Android phone (serial udid, installed app), a simulator with a build to
// reinstall, an iPhone with a build, and an iPhone with no build that starts clean through the file's reset scenario.
// Deeper cases of the setup chain, DM5 and artifacts live in run-independent.mobile.spec.ts.

import { FakeClock, FakeDriver, FakeElement } from "../adapters/mobile/fake-driver";
import { MobileAdapter } from "../adapters/mobile/mobile-adapter";
import type { MobileAdapterOptions } from "../adapters/mobile/mobile.types";
import type { ScenarioSpec, SetupSpec } from "../contracts/testing-metadata.types";
import { RecordingReporter } from "./recording-reporter";
import { orderForRun } from "./run-order";
import { runFromMetadata } from "./run-from-metadata";

/** One ordered log of what the run did, to assert on sequences. */
class Events extends RecordingReporter {
  readonly log: string[] = [];
  started?: { order?: string; shuffleSeed?: string; scenarioIds: string[] };
  onRunStart(args: { order?: string; shuffleSeed?: string; scenarioIds: string[] }) {
    this.started = args;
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
    this.log.push(`teardown-end:${args.setupId}`);
  }
}

const loc = (value: string, extra: Record<string, unknown> = {}) => ({ locator: { by: "accessibilityId", value }, ...extra });
const tap = (name: string, extra: Record<string, unknown> = {}) => ({ and: { op: "mobile.tap", with: loc(name, extra) } });
const sees = (name: string, extra: Record<string, unknown> = {}) => ({ then: { op: "mobile.expectVisible", with: loc(name, extra) } });
const launch = (clearData?: boolean) => ({ given: { op: "mobile.launch", with: clearData ? { clearData: true } : {} } });
const log = (message: string) => ({ op: "util.log", with: { message } });
const scripts = (driver: FakeDriver) => driver.callsTo("execute").map((call) => String(call.args[0]));
const clicks = (element: FakeElement) => element.calls.filter((call) => call === "click").length;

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
const resetApp: ScenarioSpec = { id: "reset-app", type: "mobile", reset: true, steps: [launch(), tap("Reset"), sees("login screen")] };

const SIM_UDID = "1674E718-0EBA-4568-9644-F18E0DDF7705";

interface Target {
  name: string;
  options: Partial<MobileAdapterOptions>;
  /** The file needs the reset scenario (an iPhone with no build). */
  withReset?: boolean;
  /** The script a clean start runs on this target (none for the reset scenario). */
  cleanScript?: RegExp;
}

const targets: Target[] = [
  { name: "an Android emulator", options: { udid: "emulator-5554", appSource: "installed" }, cleanScript: /^mobile: clearApp$/ },
  { name: "an Android phone", options: { udid: "R58M1234ABC", appSource: "installed" }, cleanScript: /^mobile: clearApp$/ },
  {
    name: "a simulator with a build",
    options: { platformName: "iOS", simulator: true, udid: SIM_UDID, appSource: "upload", appPath: "/builds/MyApp.app" },
    cleanScript: /^mobile: removeApp$/,
  },
  {
    name: "an iPhone with a build",
    options: { platformName: "iOS", simulator: false, udid: "00008110-001A2B3C4D5E6F78", appSource: "installed", appPath: "/builds/MyApp.ipa" },
    cleanScript: /^mobile: removeApp$/,
  },
  {
    name: "an iPhone with no build (reset scenario)",
    options: { platformName: "iOS", simulator: false, udid: "00008110-001A2B3C4D5E6F78", appSource: "installed", appPath: undefined },
    withReset: true,
  },
];

/** A fake device for a target, with the count of the clean starts the run did. */
function rig(target: Target, ...names: string[]) {
  const driver = new FakeDriver();
  const elements: Record<string, FakeElement> = {};
  for (const name of ["Save", "Reset", "login screen", ...names]) elements[name] = driver.add(`~${name}`, new FakeElement())[0];
  const commands: string[][] = [];
  const factory = jest.fn(async () => driver);
  const options: MobileAdapterOptions = {
    appiumUrl: "http://localhost:4723",
    udid: "emulator-5554",
    appSource: "installed",
    appPackage: "com.acme.app",
    appActivity: ".MainActivity",
    capture: { console: true },
    driverFactory: factory,
    runCommand: async (file, args) => {
      commands.push([file, ...args]);
    },
    clock: new FakeClock(),
    ...target.options,
  };
  const hooks: Array<(n: number) => void> = [];
  let cleanStarts = 0;
  const started = () => {
    cleanStarts += 1;
    hooks.forEach((hook) => hook(cleanStarts));
  };
  if (target.cleanScript) {
    const execute = driver.execute.bind(driver);
    driver.execute = async (script: string, ...rest: any[]) => {
      if (target.cleanScript!.test(script)) started();
      return execute(script, ...rest);
    };
  } else {
    // No build: the reset scenario's tap on "Reset" marks a clean start.
    const press = elements.Reset.click.bind(elements.Reset);
    elements.Reset.click = async () => {
      started();
      return press();
    };
  }
  return {
    driver,
    elements,
    options,
    factory,
    commands,
    /** Clean starts of the whole run so far. */
    cleanStarts: () => cleanStarts,
    /** Runs `fn(n)` at every clean start, after it. */
    onCleanStart: (fn: (n: number) => void) => hooks.push(fn),
    /** The scenarios plus the reset scenario when the target needs one. */
    file: (...scenarios: ScenarioSpec[]) => (target.withReset ? [resetApp, ...scenarios] : scenarios),
  };
}

describe("runFromMetadata with mobile scenarios", () => {
  let consoleLog: jest.SpyInstance;
  beforeEach(() => {
    consoleLog = jest.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => consoleLog.mockRestore());

  describe.each(targets)("on $name", (target) => {
    it("runs a scenario on its own from a clean start, on one session, and tears the session down once", async () => {
      const r = rig(target);
      const reporter = new Events();
      await runFromMetadata({ scenarios: r.file(mobileScenario("alone", { steps: [launch(true), tap("Save")] }), mobileScenario("second")), mobile: r.options, reporter });

      expect(r.factory).toHaveBeenCalledTimes(1);
      expect(r.driver.callsTo("deleteSession")).toHaveLength(1);
      expect(r.cleanStarts()).toBe(2); // one per scenario; the leading clearData of "alone" became a plain launch
      expect(clicks(r.elements.Save)).toBe(2);
      expect(reporter.runEnd).toMatchObject({ ok: true, total: 2, passed: 2, failed: 0 });
      // The reset scenario is a clean-start mechanism, never a counted scenario.
      expect(reporter.scenarioEnds.map((e) => e.id)).toEqual(["alone", "second"]);
      const cleanLog = reporter.log.filter((l) => l.startsWith("reset:"));
      if (target.withReset) {
        expect(scripts(r.driver).some((s) => /clearApp|removeApp|installApp/.test(s))).toBe(false);
        // a plain launch for the scenario, then the reset scenario's own steps
        expect(cleanLog.slice(0, 4)).toEqual(["reset:alone:mobile.launch", "reset:reset-app:mobile.launch", "reset:reset-app:mobile.tap", "reset:reset-app:mobile.expectVisible"]);
      } else if (target.cleanScript!.source.includes("clearApp")) {
        expect(scripts(r.driver).filter((s) => s === "mobile: clearApp")).toHaveLength(2);
        expect(scripts(r.driver)).not.toContain("mobile: removeApp");
      } else {
        expect(scripts(r.driver).filter((s) => s === "mobile: removeApp")).toHaveLength(2);
        expect(scripts(r.driver).filter((s) => s === "mobile: installApp")).toHaveLength(2);
        expect(scripts(r.driver)).not.toContain("mobile: clearApp");
      }
      if (target.options.simulator) {
        const resets = r.commands.filter((c) => c.join(" ") === `xcrun simctl keychain ${SIM_UDID} reset`);
        expect(resets).toHaveLength(2);
      } else {
        expect(r.commands.filter((c) => c.includes("keychain"))).toEqual([]);
      }
    });

    it("runs one selected scenario on its own: its setup chain is built from a clean start", async () => {
      const r = rig(target, "auth-button", "auth-ready");
      const reporter = new Events();
      await runFromMetadata({
        setups: [mobileSetup("auth")],
        scenarios: r.file(mobileScenario("consumer", { restoreFrom: "auth" }), mobileScenario("other")),
        scenarioIds: ["consumer"],
        mobile: r.options,
        reporter,
      });

      expect(reporter.scenarioEnds).toEqual([{ id: "consumer", ok: true }]);
      expect(r.cleanStarts()).toBe(1);
      expect(clicks(r.elements["auth-button"])).toBe(1);
      expect(clicks(r.elements.Save)).toBe(1);
    });

    it("blocks only the consumers of a setup that fails twice; another scenario still runs", async () => {
      const r = rig(target, "auth-button");
      const reporter = new Events();
      await expect(
        runFromMetadata({
          setups: [mobileSetup("auth")], // its ready element never shows
          scenarios: r.file(mobileScenario("c1", { restoreFrom: "auth" }), mobileScenario("c2", { restoreFrom: "auth" }), mobileScenario("independent")),
          mobile: r.options,
          reporter,
          failFast: false,
        }),
      ).rejects.toThrow("2 scenarios were blocked");

      expect(reporter.blocked.map((b) => [b.id, b.blockedBy.kind])).toEqual([["c1", "setup"], ["c2", "setup"]]);
      expect(reporter.scenarioEnds).toEqual([{ id: "independent", ok: true }]);
      expect(reporter.runEnd).toMatchObject({ ok: false, total: 3, passed: 1, failed: 0, blocked: 2 });
      expect(r.cleanStarts()).toBe(5); // two attempts for each consumer, one for the scenario that needs no setup
    });

    it("retries a failed ready check once from a clean start, and then passes", async () => {
      const r = rig(target, "auth-button");
      const ready = r.driver.add("~auth-ready", new FakeElement({ displayed: false }))[0];
      // The second clean start brings the app to a state where the ready check passes.
      r.onCleanStart((n) => {
        if (n === 2) ready.displayed = true;
      });
      const reporter = new Events();
      await runFromMetadata({ setups: [mobileSetup("auth")], scenarios: r.file(mobileScenario("consumer", { restoreFrom: "auth" })), mobile: r.options, reporter });

      expect(r.cleanStarts()).toBe(2);
      expect(clicks(r.elements["auth-button"])).toBe(2);
      expect(reporter.setupEnds.map((e) => [e.attempt, e.ok])).toEqual([[1, false], [2, true]]);
      expect(reporter.scenarioSetups.consumer).toMatchObject({ readyCheck: "retried" });
      expect(reporter.runEnd).toMatchObject({ ok: true, passed: 1, blocked: 0 });
    });

    it("shuffles with the seed the same way every time, and every consumer gets a clean start and the whole chain", async () => {
      const ids = ["m1", "m2", "m3", "m4", "m5", "m6"];
      const six = () => ids.map((id) => mobileScenario(id, { restoreFrom: "auth" }));
      const expected = orderForRun(six(), { order: "shuffle", shuffleSeed: "matrix-seed" }).ordered.map((s) => s.id);
      expect(expected).not.toEqual(ids);
      const runs: string[][] = [];
      for (let i = 0; i < 2; i++) {
        const r = rig(target, "auth-button", "auth-ready");
        const reporter = new Events();
        await runFromMetadata({ setups: [mobileSetup("auth")], scenarios: r.file(...six()), mobile: r.options, reporter, order: "shuffle", shuffleSeed: "matrix-seed" });
        runs.push(reporter.log.filter((l) => l.startsWith("start:")).map((l) => l.slice(6)));
        expect(reporter.started).toMatchObject({ order: "shuffle", shuffleSeed: "matrix-seed", scenarioIds: expected });
        expect(r.cleanStarts()).toBe(6);
        expect(clicks(r.elements["auth-button"])).toBe(6);
        expect(reporter.runEnd).toMatchObject({ ok: true, total: 6, passed: 6 });
      }
      expect(runs).toEqual([expected, expected]);
    });

    it("tears a setup chain down right after its consumer, children first, before the next scenario", async () => {
      const r = rig(target, "base-button", "auth-button", "auth-ready");
      const reporter = new Events();
      await runFromMetadata({
        setups: [
          mobileSetup("base", { ready: [sees("Save", { timeoutMs: 100 })], teardown: [log("undo-base")] }),
          mobileSetup("auth", { from: "base", teardown: [log("undo-auth")] }),
        ],
        scenarios: r.file(mobileScenario("first", { restoreFrom: "auth" }), mobileScenario("second")),
        mobile: r.options,
        reporter,
      });

      expect(reporter.log.filter((l) => l.startsWith("teardown"))).toEqual(["teardown:setup:auth:util.log", "teardown-end:auth", "teardown:setup:base:util.log", "teardown-end:base"]);
      const at = (entry: string) => reporter.log.indexOf(entry);
      expect(at("step:first:mobile.tap")).toBeLessThan(at("teardown:setup:auth:util.log"));
      expect(at("teardown-end:base")).toBeLessThan(at("start:second"));
    });
  });

  describe("iPhone clean-start rules", () => {
    const iphone = targets[4];

    it("fails before anything starts when there is no build and no reset scenario", async () => {
      const r = rig(iphone);
      const reporter = new Events();
      await expect(runFromMetadata({ scenarios: [mobileScenario("s")], mobile: r.options, reporter })).rejects.toThrow(
        "no build to reinstall on this iOS device and the file has no reset scenario",
      );
      expect(r.driver.calls).toEqual([]);
      expect(reporter.runEnd).toMatchObject({ ok: false });
      expect(reporter.scenarioEnds).toEqual([]);
    });

    it("never uses the reset scenario when there is a build to reinstall", async () => {
      const r = rig(targets[3]);
      const reporter = new Events();
      await runFromMetadata({ scenarios: [resetApp, mobileScenario("s")], mobile: r.options, reporter });
      expect(scripts(r.driver)).toEqual(expect.arrayContaining(["mobile: removeApp", "mobile: installApp"]));
      expect(reporter.log.some((l) => l.includes("reset-app"))).toBe(false);
      expect(reporter.runEnd).toMatchObject({ ok: true, total: 1, passed: 1 });
    });
  });

  describe("on an Android emulator", () => {
    const emulator = targets[0];

    it("clears an installed app in place, with no build and no reset scenario", async () => {
      const r = rig(emulator);
      await runFromMetadata({ scenarios: [mobileScenario("s")], mobile: r.options, reporter: new Events() });
      expect(scripts(r.driver)).toContain("mobile: clearApp");
      expect(scripts(r.driver).some((s) => /removeApp|installApp/.test(s))).toBe(false);
    });

    it("fails before anything starts, and still reports run.end, when the run has no mobile options", async () => {
      const reporter = new Events();
      await expect(runFromMetadata({ scenarios: [mobileScenario("m")], reporter })).rejects.toThrow(
        'Scenario "m" is a mobile scenario but the run has no mobile options',
      );
      expect(reporter.runEnd).toMatchObject({ ok: false });
      expect(reporter.scenarioEnds).toEqual([]);
    });

    it("refuses a ui op in a mobile scenario before a session starts", async () => {
      const r = rig(emulator);
      const bad: ScenarioSpec = { id: "bad", type: "mobile", steps: [{ op: "ui.click", with: { selector: "#x" } }] };
      await expect(runFromMetadata({ scenarios: [bad], mobile: r.options, reporter: new Events() })).rejects.toThrow('Scenario "bad": a mobile scenario cannot use ui.click');
      expect(r.factory).not.toHaveBeenCalled();
    });

    it("never starts a mobile session for a run without mobile scenarios", async () => {
      const r = rig(emulator);
      const apiOnly: ScenarioSpec = { id: "api-only", type: "api", steps: [log("hello")] };
      const reporter = new Events();
      await runFromMetadata({ scenarios: [apiOnly], mobile: r.options, reporter });
      expect(r.factory).not.toHaveBeenCalled();
      expect(reporter.runEnd).toMatchObject({ ok: true, passed: 1 });
    });

    it("reports a step's slowest device call only when it was slow, afresh for each step", async () => {
      const r = rig(emulator);
      const reporter = new Events();
      const slowest = jest.spyOn(MobileAdapter.prototype, "takeSlowestCallMs").mockReturnValue(120);
      slowest.mockReturnValueOnce(120).mockReturnValueOnce(31_000); // the clean start's launch comes first
      try {
        await runFromMetadata({ scenarios: [mobileScenario("s")], mobile: r.options, reporter });
      } finally {
        slowest.mockRestore();
      }
      const reported = reporter.stepEnds.filter((e) => !e.setup);
      expect(reported.map((e) => e.op)).toEqual(["mobile.launch", "mobile.tap"]);
      expect(reported.map((e) => e.slowestCallMs)).toEqual([31_000, undefined]);
    });

    it("on failure attaches the device log to the scenario and the recording to the run, but no screenshot unless asked", async () => {
      const r = rig(emulator);
      const reads: Array<Array<{ level: string; message: string }>> = [[], [{ level: "ALL", message: "10-09 09:49:37.434   363  3815 E AndroidRuntime: crash" }]];
      r.driver.getLogs = async () => reads.shift() ?? [];
      const reporter = new Events();
      const failing = mobileScenario("bad", { steps: [{ op: "mobile.tap", with: loc("Missing", { timeoutMs: 100 }) }] });
      await expect(runFromMetadata({ scenarios: [failing], mobile: r.options, reporter })).rejects.toThrow("No element matches");
      expect(reporter.attachments.map((a) => [a.scenarioId, a.name])).toEqual([["bad", "console.json"]]);
      // With the recording comes where each mobile scenario is in it, for the run page's jump-to buttons.
      expect(reporter.runArtifacts.map((a) => a.name)).toEqual(["run.mp4", "run-timeline.json"]);
      expect(reporter.runEnd).toMatchObject({ ok: false, failed: 1 });
      expect(r.driver.callsTo("deleteSession")).toHaveLength(1);
    });

    it("discards the recording of a passing run unless the run asks to keep every video", async () => {
      for (const [keepVideo, names] of [[undefined, []], ["failed", []], ["always", ["run.mp4"]]] as const) {
        const r = rig(emulator);
        const reporter = new Events();
        await runFromMetadata({ scenarios: [mobileScenario("s")], mobile: r.options, reporter, ...(keepVideo ? { keepVideo } : {}) });
        expect(reporter.runArtifacts.map((a) => a.name)).toEqual(names);
        expect(reporter.attachments).toEqual([]);
      }
    });

    it("treats a scenario of type mixed with a mobile step as a mobile scenario today (routing keys on the mobile op)", async () => {
      // Documents current behaviour: routing uses "type is mobile OR any mobile.* op"; validation keys on type === "mobile".
      const r = rig(emulator);
      const reporter = new Events();
      const mixed: ScenarioSpec = { id: "mixed", type: "mixed", steps: [launch(), tap("Save")] };
      await runFromMetadata({ scenarios: [mixed], mobile: r.options, reporter });
      expect(r.factory).toHaveBeenCalledTimes(1);
      expect(clicks(r.elements.Save)).toBe(1);
      expect(reporter.runEnd).toMatchObject({ ok: true, passed: 1 });
    });
  });

  describe("self-healing and optional steps", () => {
    const emulator = targets[0];

    it("passes a step that needed its fallback and reports the heal on scenario.end", async () => {
      const r = rig(emulator);
      const renamed = r.driver.add("~Save order", new FakeElement())[0];
      const healable = mobileScenario("heal", {
        steps: [launch(true), { when: { op: "mobile.tap", with: { locator: { by: "accessibilityId", value: "Old" }, fallbacks: [{ by: "accessibilityId", value: "Save order" }] } } }],
      });
      const reporter = new Events();
      await runFromMetadata({ scenarios: [healable], mobile: r.options, reporter });
      expect(renamed.calls).toContain("click");
      expect(reporter.scenarioEnds).toEqual([{ id: "heal", ok: true }]);
      expect(reporter.heals.heal).toEqual([
        expect.objectContaining({
          scenarioId: "heal",
          op: "mobile.tap",
          stepPath: "steps[1].when",
          field: "locator",
          from: { by: "accessibilityId", value: "Old" },
          to: { by: "accessibilityId", value: "Save order" },
          strategy: "fallback",
          policy: "report",
        }),
      ]);
    });

    it("does not heal when the run turns healing off, and the step fails as before", async () => {
      const r = rig(emulator);
      r.driver.add("~Save order", new FakeElement());
      const healable = mobileScenario("no-heal", {
        steps: [{ op: "mobile.tap", with: { locator: { by: "accessibilityId", value: "Old" }, timeoutMs: 100, fallbacks: [{ by: "accessibilityId", value: "Save order" }] } }],
      });
      const reporter = new Events();
      await expect(runFromMetadata({ scenarios: [healable], mobile: { ...r.options, healing: "off" }, reporter })).rejects.toThrow("No element matches");
      expect(reporter.heals).toEqual({});
    });

    it("keeps one scenario's heals out of the next", async () => {
      const r = rig(emulator);
      r.driver.add("~Save order", new FakeElement());
      const healing = mobileScenario("first", {
        steps: [{ op: "mobile.tap", with: { locator: { by: "accessibilityId", value: "Old" }, fallbacks: [{ by: "accessibilityId", value: "Save order" }] } }],
      });
      const reporter = new Events();
      await runFromMetadata({ scenarios: [healing, mobileScenario("second")], mobile: r.options, reporter });
      expect(Object.keys(reporter.heals)).toEqual(["first"]);
    });

    describe("optional steps", () => {
      const optionalTap = (over: Record<string, unknown>) =>
        mobileScenario("opt", { steps: [{ when: { op: "mobile.tap", with: { locator: { by: "accessibilityId", value: "Maybe" }, optional: true, ...over } } }] });

      it("passes without doing anything when the element is not there", async () => {
        const r = rig(emulator);
        const reporter = new Events();
        await runFromMetadata({ scenarios: [optionalTap({ timeoutMs: 100 })], mobile: r.options, reporter });
        expect(reporter.runEnd).toMatchObject({ ok: true, passed: 1 });
      });

      it("taps the element when it is there", async () => {
        const r = rig(emulator);
        const [maybe] = r.driver.add("~Maybe", new FakeElement());
        await runFromMetadata({ scenarios: [optionalTap({})], mobile: r.options, reporter: new Events() });
        expect(maybe.calls).toContain("click");
      });

      it("still fails on anything other than a missing element, such as a locator that is not valid", async () => {
        const r = rig(emulator);
        await expect(runFromMetadata({ scenarios: [optionalTap({ locator: "Maybe" })], mobile: r.options, reporter: new Events() })).rejects.toThrow("locator must be an object");
      });

      it("does not heal: an optional step looks only for its own locator", async () => {
        const r = rig(emulator);
        r.driver.add("~Other name", new FakeElement());
        const reporter = new Events();
        await runFromMetadata({ scenarios: [optionalTap({ timeoutMs: 100, fallbacks: [{ by: "accessibilityId", value: "Other name" }] })], mobile: r.options, reporter });
        expect(reporter.heals).toEqual({});
      });
    });
  });
});
