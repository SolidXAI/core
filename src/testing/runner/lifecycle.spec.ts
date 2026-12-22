import type { ScenarioSpec } from "../contracts/testing-metadata.types";
import { cleanStartProblem, scenarioNeedsMobile, scenarioNeedsUi, withoutLeadingClear } from "./lifecycle";

const scenario = (type: ScenarioSpec["type"], steps: ScenarioSpec["steps"]): ScenarioSpec => ({ id: "s1", type, steps });

describe("scenarioNeedsMobile", () => {
  it("is true for a mobile scenario, even with no steps", () => {
    expect(scenarioNeedsMobile(scenario("mobile", []))).toBe(true);
  });

  it("is true when any step, in any block shape, is a mobile op", () => {
    expect(scenarioNeedsMobile(scenario("mixed", [{ op: "util.log" }, { given: { op: "mobile.launch" } }]))).toBe(true);
    expect(scenarioNeedsMobile(scenario("api", [{ then: [{ op: "assert.equals" }, { op: "mobile.expectVisible" }] }]))).toBe(true);
    expect(scenarioNeedsMobile(scenario("api", [{ and: { op: "mobile.tap" } }]))).toBe(true);
  });

  it("is false for api and ui scenarios", () => {
    expect(scenarioNeedsMobile(scenario("api", [{ op: "api.request" }]))).toBe(false);
    expect(scenarioNeedsMobile(scenario("ui", [{ op: "ui.goto" }]))).toBe(false);
  });

  it("does not make a mobile scenario need a browser", () => {
    expect(scenarioNeedsUi(scenario("mobile", [{ op: "mobile.tap" }]))).toBe(false);
  });
});

describe("withoutLeadingClear and cleanStartProblem", () => {
  const launchClear = { given: { op: "mobile.launch", with: { clearData: true, timeoutMs: 5 } } };
  const reset: ScenarioSpec = { id: "reset-app", type: "mobile", reset: true, steps: [] };

  it("turns a leading clearData launch into a plain launch and keeps the rest", () => {
    const original = scenario("mobile", [launchClear, { when: { op: "mobile.tap" } }]);
    const stripped = withoutLeadingClear(original);
    expect(stripped.steps).toEqual([{ given: { op: "mobile.launch", with: { timeoutMs: 5 } } }, { when: { op: "mobile.tap" } }]);
    expect(original.steps[0]).toBe(launchClear);
  });

  it("returns the same scenario when it does not start with a clear", () => {
    const plain = scenario("mobile", [{ given: { op: "mobile.launch" } }]);
    expect(withoutLeadingClear(plain)).toBe(plain);
  });

  it("needs nothing on a device that can reinstall", () => {
    expect(cleanStartProblem([scenario("mobile", [])], { noReinstall: false })).toBeUndefined();
  });

  it("asks for a reset scenario for every mobile scenario when there is no build, and ignores other scenarios", () => {
    expect(cleanStartProblem([scenario("mobile", [{ op: "mobile.tap" }])], { noReinstall: true })).toContain("no reset scenario");
    expect(cleanStartProblem([scenario("api", [{ op: "api.request" }])], { noReinstall: true })).toBeUndefined();
    expect(cleanStartProblem([scenario("mobile", [{ op: "mobile.tap" }])], { noReinstall: true }, reset)).toBeUndefined();
  });

  it("refuses a clear partway through when there is no build, even with a reset scenario", () => {
    const partway = scenario("mobile", [{ op: "mobile.tap" }, launchClear]);
    expect(cleanStartProblem([partway], { noReinstall: true }, reset)).toContain("clears the app's data partway through");
  });
});
