// Purpose: a failed scenario is retried (whole scenario, setup not re-run), passed-on-retry is reported, and a
// canceled run or a failure the caller says is not retriable is not retried.

import type { TestContext } from "../contracts/runtime-context.types";
import type { ScenarioSpec } from "../contracts/testing-metadata.types";
import { SimpleResourceStore } from "./resource-store";
import { StepRegistry } from "./step-registry";
import { TestingEngine } from "./testing-engine";

function build(failTimes: number, defaults?: { retries?: number; retriesOverride?: boolean }, shouldRetry?: (e: unknown) => boolean) {
  let calls = 0;
  const registry = new StepRegistry();
  registry.register("test.flaky", async () => {
    calls += 1;
    if (calls <= failTimes) throw new Error(`boom ${calls}`);
  });
  const ends: any[] = [];
  const reporter = {
    onScenarioStart: jest.fn(),
    onScenarioEnd: (_s: any, r: any) => ends.push(r),
    onStepStart: () => undefined,
    onStepEnd: () => undefined,
  } as any;
  const ctx = { reporter, resources: new SimpleResourceStore() } as unknown as TestContext;
  const scenario = { id: "s", type: "api", steps: [{ given: { op: "test.flaky" } }] } as unknown as ScenarioSpec;
  const engine = new TestingEngine(registry, defaults, shouldRetry);
  return { engine, ctx, scenario, ends, calls: () => calls };
}

describe("TestingEngine scenario retries", () => {
  it("marks a scenario that passes on the retry, and holds back the failed attempt", async () => {
    const { engine, ctx, scenario, ends } = build(1, { retries: 1 });
    await engine.runScenario(scenario, ctx as any);
    expect(ends).toHaveLength(2);
    expect(ends[0]).toMatchObject({ ok: false, willRetry: true, attempt: 1 });
    expect(ends[1]).toMatchObject({ ok: true, attempt: 2, passedOnRetry: true });
    expect(String(ends[1].firstError)).toContain("boom 1");
    expect(ends[1].willRetry).toBeUndefined();
  });

  it("does not mark a first-attempt pass", async () => {
    const { engine, ctx, scenario, ends } = build(0, { retries: 1 });
    await engine.runScenario(scenario, ctx as any);
    expect(ends[0].passedOnRetry).toBeUndefined();
    expect(ends[0].willRetry).toBeUndefined();
  });

  it("fails after the retries are used up", async () => {
    const { engine, ctx, scenario, ends, calls } = build(5, { retries: 1 });
    await expect(engine.runScenario(scenario, ctx as any)).rejects.toThrow("boom 2");
    expect(calls()).toBe(2);
    expect(ends[1]).toMatchObject({ ok: false, attempt: 2 });
    expect(ends[1].willRetry).toBeUndefined();
  });

  it("does not retry with retries 0, and a scenario's own retries wins", async () => {
    const a = build(1, { retries: 0 });
    await expect(a.engine.runScenario(a.scenario, a.ctx as any)).rejects.toThrow("boom 1");
    expect(a.calls()).toBe(1);
    const b = build(1, { retries: 0 });
    await b.engine.runScenario({ ...b.scenario, retries: 1 }, b.ctx as any);
    expect(b.calls()).toBe(2);
  });

  it("does not retry when shouldRetry says no (canceled run)", async () => {
    const { engine, ctx, scenario, ends, calls } = build(1, { retries: 2 }, () => false);
    await expect(engine.runScenario(scenario, ctx as any)).rejects.toThrow("boom 1");
    expect(calls()).toBe(1);
    expect(ends).toHaveLength(1);
    expect(ends[0].willRetry).toBeUndefined();
  });

  it("reports the scenario as failed when preparing the retry fails", async () => {
    const { engine, ctx, scenario, ends } = build(5, { retries: 1 });
    await expect(
      engine.runScenario(scenario, ctx as any, [], async () => {
        throw new Error("setup gone");
      }),
    ).rejects.toThrow("setup gone");
    expect(ends[0]).toMatchObject({ willRetry: true });
    expect(ends[1]).toMatchObject({ ok: false });
    expect(ends[1].willRetry).toBeUndefined();
  });

  it("a retries value set for the run wins over the scenario's own, and a scenario's own is capped at 3", async () => {
    const a = build(1, { retries: 0, retriesOverride: true });
    await expect(a.engine.runScenario({ ...a.scenario, retries: 2 }, a.ctx as any)).rejects.toBeDefined();
    expect(a.calls()).toBe(1);
    const b = build(10, {});
    await expect(b.engine.runScenario({ ...b.scenario, retries: 9 }, b.ctx as any)).rejects.toBeDefined();
    expect(b.calls()).toBe(4);
  });
});
