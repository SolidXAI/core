import type { ScenarioSpec, SetupSpec } from "../contracts/testing-metadata.types";
import { setupChain, setupHash, validateIndependent } from "./setup-graph";

const GOTO = { given: { op: "ui.goto", with: { url: "/" } } };
const CLICK = { when: { op: "ui.click", with: { selector: "button" } } };

function scn(id: string, extra: Partial<ScenarioSpec> = {}): ScenarioSpec {
  return { id, type: "ui", steps: [GOTO], ...extra } as ScenarioSpec;
}

function setup(id: string, extra: Partial<SetupSpec> = {}): SetupSpec {
  return { id, name: id, type: "ui", steps: [GOTO], ready: [GOTO], ...extra } as SetupSpec;
}

function byIdOf(setups: SetupSpec[]): Map<string, SetupSpec> {
  return new Map(setups.map((s) => [s.id, s]));
}

describe("validateIndependent", () => {
  it("reports no errors for a valid chain auth-default -> project-exists", () => {
    const setups = [setup("auth-default"), setup("project-exists", { from: "auth-default" })];
    const scenarios = [scn("create-project", { restoreFrom: "project-exists" }), scn("sign-in", { restoreFrom: { setup: "auth-default", fresh: true } })];
    const result = validateIndependent(scenarios, setups);
    expect([...result.setupErrors]).toEqual([]);
    expect([...result.scenarioErrors]).toEqual([]);
  });

  it("accepts a setup without scope, and a setup that still has scope (it is ignored)", () => {
    const result = validateIndependent(
      [scn("a", { restoreFrom: "old-setup" }), scn("b", { restoreFrom: "auth-default" })],
      [setup("old-setup", { scope: "scenario" }), setup("auth-default")],
    );
    expect([...result.setupErrors]).toEqual([]);
    expect([...result.scenarioErrors]).toEqual([]);
  });

  it("flags a setup id shared with another setup", () => {
    const result = validateIndependent([], [setup("auth-default"), setup("auth-default")]);
    expect(result.setupErrors.get("auth-default")).toBe('Setup "auth-default" has the same id as another scenario or setup');
  });

  it("flags a setup id shared with a scenario", () => {
    const result = validateIndependent([scn("auth-default")], [setup("auth-default")]);
    expect(result.setupErrors.get("auth-default")).toBe('Setup "auth-default" has the same id as another scenario or setup');
  });

  it("flags a from that names an unknown setup", () => {
    const result = validateIndependent([], [setup("project-exists", { from: "ghost" })]);
    expect(result.setupErrors.get("project-exists")).toBe('Setup "project-exists" builds on unknown setup "ghost"');
  });

  it("flags every member of a from cycle", () => {
    const result = validateIndependent([], [setup("a", { from: "b" }), setup("b", { from: "a" })]);
    expect(result.setupErrors.get("a")).toBe('Setup "a" is part of a from cycle: a → b → a');
    expect(result.setupErrors.get("b")).toBe('Setup "b" is part of a from cycle: b → a → b');
  });

  it("flags a ui or mixed setup with no ready steps", () => {
    const result = validateIndependent([], [setup("auth-default", { ready: undefined }), setup("mixed-one", { type: "mixed", ready: [] })]);
    expect(result.setupErrors.get("auth-default")).toBe('Setup "auth-default" needs ready steps (ui and mixed setups)');
    expect(result.setupErrors.get("mixed-one")).toBe('Setup "mixed-one" needs ready steps (ui and mixed setups)');
  });

  it("flags a ready list whose first step is not ui.goto", () => {
    const result = validateIndependent([], [setup("auth-default", { ready: [CLICK] })]);
    expect(result.setupErrors.get("auth-default")).toBe('Setup "auth-default": the first ready step must be ui.goto');
  });

  it("flags a child whose parent is invalid", () => {
    const result = validateIndependent([], [setup("auth-default", { ready: undefined }), setup("project-exists", { from: "auth-default" })]);
    expect(result.setupErrors.get("project-exists")).toBe('Setup "project-exists": its parent "auth-default" is invalid');
  });

  it("flags a scenario session of shared or restore, and allows fresh", () => {
    const result = validateIndependent(
      [scn("a", { session: "shared" }), scn("b", { session: "restore" }), scn("c", { session: "fresh" })],
      [],
    );
    expect(result.scenarioErrors.get("a")).toBe('Scenario "a": session "shared" is not allowed for ui and api scenarios; run the migration');
    expect(result.scenarioErrors.get("b")).toBe('Scenario "b": session "restore" is not allowed for ui and api scenarios; run the migration');
    expect(result.scenarioErrors.has("c")).toBe(false);
  });

  it("flags saveSession", () => {
    const result = validateIndependent([scn("a", { saveSession: true })], []);
    expect(result.scenarioErrors.get("a")).toBe('Scenario "a": saveSession is not allowed for ui and api scenarios; run the migration');
  });

  it("allows saveSession: false (it saves nothing)", () => {
    const result = validateIndependent([scn("a", { saveSession: false })], []);
    expect(result.scenarioErrors.has("a")).toBe(false);
  });

  it("flags a malformed restoreFrom", () => {
    const result = validateIndependent([scn("a", { restoreFrom: { setup: "" } as any })], []);
    expect(result.scenarioErrors.get("a")).toBe('Scenario "a": restoreFrom must be a setup id or { setup, fresh }');
  });

  it("flags a restoreFrom that names a scenario", () => {
    const result = validateIndependent([scn("a", { restoreFrom: "b" }), scn("b")], []);
    expect(result.scenarioErrors.get("a")).toBe('Scenario "a": restoreFrom must name a setup; run the migration ("b" is a scenario)');
  });

  it("flags a restoreFrom that names an unknown setup", () => {
    const result = validateIndependent([scn("a", { restoreFrom: "ghost" })], []);
    expect(result.scenarioErrors.get("a")).toBe('Scenario "a": restoreFrom names unknown setup "ghost"');
  });

  it("flags a restoreFrom that names a setup with a setup error", () => {
    const result = validateIndependent([scn("a", { restoreFrom: "auth-default" })], [setup("auth-default", { ready: [] })]);
    expect(result.scenarioErrors.get("a")).toBe(
      'Scenario "a": its setup "auth-default" is invalid: Setup "auth-default" needs ready steps (ui and mixed setups)',
    );
  });

  it("flags a dependsOn that names an unknown scenario", () => {
    const result = validateIndependent([scn("a", { dependsOn: ["ghost"] })], []);
    expect(result.scenarioErrors.get("a")).toBe('Scenario "a" depends on unknown scenario "ghost"');
  });

  it("flags every member of a dependsOn cycle", () => {
    const result = validateIndependent([scn("a", { dependsOn: ["b"] }), scn("b", { dependsOn: ["a"] })], []);
    expect(result.scenarioErrors.get("a")).toBe('Scenario "a" is part of a dependsOn cycle: a → b → a');
    expect(result.scenarioErrors.get("b")).toBe('Scenario "b" is part of a dependsOn cycle: b → a → b');
  });

  it("flags a ui or mixed scenario whose first step is not ui.goto", () => {
    const result = validateIndependent([scn("a", { steps: [CLICK] }), scn("b", { type: "mixed", steps: [CLICK] })], []);
    expect(result.scenarioErrors.get("a")).toBe('Scenario "a": the first ui step must be ui.goto');
    expect(result.scenarioErrors.get("b")).toBe('Scenario "b": the first ui step must be ui.goto');
  });

  it("checks the first ui step, not the first step, of a mixed or ui scenario", () => {
    const API = { given: { op: "api.post", with: { path: "/projects" } } };
    const UTIL = { given: { op: "util.wait", with: { ms: 1 } } };
    const result = validateIndependent(
      [
        scn("a", { type: "mixed", steps: [API, GOTO, CLICK] }),
        scn("b", { type: "mixed", steps: [API, CLICK] }),
        scn("c", { steps: [UTIL, GOTO] }),
        scn("d", { type: "mixed", steps: [API] }),
      ],
      [],
    );
    expect(result.scenarioErrors.has("a")).toBe(false);
    expect(result.scenarioErrors.get("b")).toBe('Scenario "b": the first ui step must be ui.goto');
    expect(result.scenarioErrors.has("c")).toBe(false);
    expect(result.scenarioErrors.has("d")).toBe(false);
  });

  describe("mobile", () => {
    const TAP = { when: { op: "mobile.tap", with: { locator: { by: "accessibilityId", value: "x" } } } };
    const LAUNCH_CLEAR = { given: { op: "mobile.launch", with: { clearData: true } } };
    const READY = { then: { op: "mobile.expectVisible", with: { locator: { by: "accessibilityId", value: "home" } } } };
    const msetup = (id: string, extra: Partial<SetupSpec> = {}) =>
      setup(id, { type: "mobile", steps: [TAP], ready: [READY], ...extra } as any);
    const mscn = (id: string, extra: Partial<ScenarioSpec> = {}) => scn(id, { type: "mobile", steps: [TAP], ...extra } as any);

    it("accepts a valid mobile scenario with a mobile setup chain, and session fresh", () => {
      const result = validateIndependent(
        [mscn("m1", { restoreFrom: "child", session: "fresh" }), mscn("m2", { dependsOn: ["m1"] })],
        [msetup("auth-default"), msetup("child", { from: "auth-default" })],
      );
      expect([...result.setupErrors]).toEqual([]);
      expect([...result.scenarioErrors]).toEqual([]);
    });

    it("rejects forbidden session fields, a scenario restoreFrom and bad dependsOn", () => {
      const result = validateIndependent(
        [
          mscn("a", { session: "shared" }),
          mscn("b", { session: "restore" }),
          mscn("c", { saveSession: true }),
          mscn("d", { restoreFrom: "a" }),
          mscn("e", { dependsOn: ["ghost"] }),
          mscn("f", { dependsOn: ["g"] }),
          mscn("g", { dependsOn: ["f"] }),
        ],
        [],
      );
      expect(result.scenarioErrors.get("a")).toBe('Scenario "a": session "shared" is not allowed for mobile scenarios; run the migration');
      expect(result.scenarioErrors.get("b")).toBe('Scenario "b": session "restore" is not allowed for mobile scenarios; run the migration');
      expect(result.scenarioErrors.get("c")).toBe('Scenario "c": saveSession is not allowed for mobile scenarios; run the migration');
      expect(result.scenarioErrors.get("d")).toBe('Scenario "d": restoreFrom must name a setup; run the migration ("a" is a scenario)');
      expect(result.scenarioErrors.get("e")).toBe('Scenario "e" depends on unknown scenario "ghost"');
      expect(result.scenarioErrors.get("f")).toBe('Scenario "f" is part of a dependsOn cycle: f → g → f');
    });

    it("requires a mobile setup to have ready steps and only mobile or util ops", () => {
      const result = validateIndependent(
        [],
        [
          msetup("no-ready", { ready: [] }),
          msetup("ui-step", { steps: [CLICK] }),
          msetup("ui-ready", { ready: [GOTO] }),
          msetup("util-ok", { steps: [{ given: { op: "util.wait", with: { ms: 1 } } }, TAP] } as any),
        ],
      );
      expect(result.setupErrors.get("no-ready")).toBe('Setup "no-ready" needs ready steps (mobile setups)');
      expect(result.setupErrors.get("ui-step")).toBe('Setup "ui-step": a mobile setup can only use mobile and util steps, found ui.click');
      expect(result.setupErrors.get("ui-ready")).toBe('Setup "ui-ready": a mobile setup can only use mobile and util steps, found ui.goto');
      expect(result.setupErrors.has("util-ok")).toBe(false);
    });

    it("rejects mixing mobile and non-mobile setups and scenarios", () => {
      const result = validateIndependent(
        [mscn("m", { restoreFrom: "web" }), scn("w", { restoreFrom: "mob" })],
        [setup("web"), msetup("mob"), msetup("bad-child", { from: "web" })],
      );
      expect(result.scenarioErrors.get("m")).toBe('Scenario "m": a mobile scenario cannot restore the ui setup "web"');
      expect(result.scenarioErrors.get("w")).toBe('Scenario "w": a ui scenario cannot restore the mobile setup "mob"');
      expect(result.setupErrors.get("bad-child")).toBe('Setup "bad-child": a mobile setup cannot build on the ui setup "web"');
    });

    it("rejects a leading mobile.launch with clearData when restoring a setup, and ui steps", () => {
      const result = validateIndependent(
        [
          mscn("a", { restoreFrom: "auth", steps: [LAUNCH_CLEAR, TAP] }),
          mscn("b", { restoreFrom: "auth", steps: [{ given: { op: "mobile.launch", with: { clearData: false } } }, TAP] } as any),
          mscn("c", { restoreFrom: "auth", steps: [TAP, CLICK] }),
        ],
        [msetup("auth")],
      );
      expect(result.scenarioErrors.get("a")).toBe('Scenario "a": the first mobile.launch must not use clearData; it would wipe the restored setup');
      expect(result.scenarioErrors.has("b")).toBe(false);
      expect(result.scenarioErrors.get("c")).toBe('Scenario "c": a mobile scenario cannot use ui.click');
    });

    it("allows a leading mobile.launch with clearData when the scenario restores no setup", () => {
      const result = validateIndependent([mscn("a", { steps: [LAUNCH_CLEAR, TAP] })], []);
      expect(result.scenarioErrors.has("a")).toBe(false);
    });

    it("reports an invalid mobile setup on the scenario that restores it", () => {
      const result = validateIndependent([mscn("m", { restoreFrom: "bad" })], [msetup("bad", { ready: [] })]);
      expect(result.scenarioErrors.get("m")).toContain('its setup "bad" is invalid');
    });
  });
});

describe("setupChain", () => {
  it("returns the root first and ends with the setup itself", () => {
    const byId = byIdOf([setup("auth-default"), setup("project-exists", { from: "auth-default" })]);
    expect(setupChain("project-exists", byId)).toEqual(["auth-default", "project-exists"]);
  });

  it("terminates on a from cycle", () => {
    const byId = byIdOf([setup("a", { from: "b" }), setup("b", { from: "a" })]);
    expect(setupChain("a", byId)).toEqual(["b", "a"]);
  });
});

describe("setupHash", () => {
  it("changes when a parent's steps change", () => {
    const before = byIdOf([setup("auth-default"), setup("project-exists", { from: "auth-default" })]);
    const after = byIdOf([
      setup("auth-default", { steps: [GOTO, CLICK] }),
      setup("project-exists", { from: "auth-default" }),
    ]);
    expect(setupHash("project-exists", before)).not.toBe(setupHash("project-exists", after));
  });

  it("is the same with and without the deprecated scope", () => {
    const without = byIdOf([setup("auth-default"), setup("project-exists", { from: "auth-default" })]);
    const withRun = byIdOf([setup("auth-default", { scope: "run" }), setup("project-exists", { from: "auth-default", scope: "run" })]);
    const withScenario = byIdOf([setup("auth-default", { scope: "scenario" }), setup("project-exists", { from: "auth-default", scope: "scenario" })]);
    expect(setupHash("project-exists", withRun)).toBe(setupHash("project-exists", without));
    expect(setupHash("project-exists", withScenario)).toBe(setupHash("project-exists", without));
  });

  it("changes when a nested value in the setup itself changes", () => {
    const before = byIdOf([setup("auth-default")]);
    const after = byIdOf([setup("auth-default", { steps: [{ given: { op: "ui.goto", with: { url: "/login" } } }] })]);
    expect(setupHash("auth-default", before)).not.toBe(setupHash("auth-default", after));
  });

  it("does not depend on key order", () => {
    const a = byIdOf([setup("auth-default", { name: "Signed in" })]);
    const b = byIdOf([{ name: "Signed in", ready: [GOTO], steps: [GOTO], type: "ui", id: "auth-default" } as SetupSpec]);
    expect(setupHash("auth-default", a)).toBe(setupHash("auth-default", b));
  });

  it("does not depend on nested key order", () => {
    const a = byIdOf([setup("x", { steps: [{ given: { op: "ui.goto", with: { url: "/", timeout: 5 } } }] })]);
    const b = byIdOf([setup("x", { steps: [{ given: { with: { timeout: 5, url: "/" }, op: "ui.goto" } }] })]);
    expect(setupHash("x", a)).toBe(setupHash("x", b));
  });
});
