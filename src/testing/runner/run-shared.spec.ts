import type { ScenarioSpec } from "../contracts/testing-metadata.types";
import { splitResetScenario } from "./run-shared";

const scenario = (id: string, over: Partial<ScenarioSpec> = {}): ScenarioSpec => ({
  id,
  type: "mobile",
  steps: [{ given: { op: "mobile.launch" } }, { when: { op: "mobile.tap", with: { locator: { by: "accessibilityId", value: id } } } }],
  ...over,
});

describe("splitResetScenario", () => {
  it("leaves a file without a reset scenario alone", () => {
    const all = [scenario("a"), scenario("b")];
    expect(splitResetScenario(all)).toEqual({ rest: all });
  });

  it("takes the reset scenario out, so it is never run or counted on its own", () => {
    const reset = scenario("reset", { reset: true });
    const a = scenario("a");
    expect(splitResetScenario([a, reset])).toEqual({ reset, rest: [a] });
  });

  it("refuses two reset scenarios, naming both", () => {
    expect(() => splitResetScenario([scenario("r1", { reset: true }), scenario("r2", { reset: true })])).toThrow('found "r1", "r2"');
  });

  it("refuses a reset scenario that depends on, saves or restores a session", () => {
    for (const over of [{ dependsOn: ["x"] }, { saveSession: true }, { session: "restore" as const }, { session: "fresh" as const }]) {
      expect(() => splitResetScenario([scenario("reset", { reset: true, ...over })])).toThrow("has to work from any state");
    }
    expect(() => splitResetScenario([scenario("reset", { reset: true, session: "shared" })])).not.toThrow();
  });

  it("refuses a scenario that depends on the reset scenario", () => {
    expect(() => splitResetScenario([scenario("reset", { reset: true }), scenario("a", { dependsOn: ["reset"] })])).toThrow(
      'Scenario "a" depends on the reset scenario "reset"',
    );
  });
});
