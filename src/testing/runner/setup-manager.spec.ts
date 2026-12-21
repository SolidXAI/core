import type { SetupSpec, StepBlock } from "../contracts/testing-metadata.types";
import { SetupFailedError, SetupManager, type SetupManagerDeps } from "./setup-manager";
import { InMemorySessionStore, type SetupState } from "./session-store";

const STEP: StepBlock = { given: { op: "api.get", with: { path: "/" } } };

function setup(id: string, extra: Partial<SetupSpec> = {}): SetupSpec {
  return { id, name: id, type: "api", steps: [STEP], ...extra } as SetupSpec;
}

type RunStepsArgs = Parameters<SetupManagerDeps["runSteps"]>[0];

interface FakeOptions {
  /** Setup id → number of attempts that throw before one succeeds. */
  failures?: Record<string, number>;
  /** Setup id → number of ready checks (kind "ready") that throw before one succeeds. */
  readyFailures?: Record<string, number>;
  /** Setup id → resources the setup's steps saved. */
  resources?: Record<string, Record<string, unknown>>;
  /** Setup id → browser state the setup returns. */
  state?: Record<string, SetupState>;
  /** Set `value` to true to simulate a canceled run; `onCall` runs at the start of every runSteps call. */
  canceled?: { value: boolean; onCall?: (args: RunStepsArgs) => void };
}

function build(setups: SetupSpec[], opts: FakeOptions = {}) {
  const failuresLeft: Record<string, number> = { ...opts.failures };
  const readyFailuresLeft: Record<string, number> = { ...opts.readyFailures };
  const calls: RunStepsArgs[] = [];
  const runSteps = jest.fn(async (args: RunStepsArgs) => {
    calls.push(args);
    opts.canceled?.onCall?.(args);
    if (args.kind === "ready" && (readyFailuresLeft[args.setup.id] ?? 0) > 0) {
      readyFailuresLeft[args.setup.id]--;
      throw new Error(`not ready ${args.setup.id}`);
    }
    if ((failuresLeft[args.setup.id] ?? 0) > 0) {
      failuresLeft[args.setup.id]--;
      throw new Error(`boom ${args.setup.id}\nsecond line`);
    }
    return {
      state: opts.state?.[args.setup.id],
      resources: { ...opts.resources?.[args.setup.id] },
    };
  });
  const onSetupStart = jest.fn();
  const onSetupEnd = jest.fn();
  const reporter = {
    onScenarioStart: jest.fn(),
    onScenarioEnd: jest.fn(),
    onStepStart: jest.fn(),
    onStepEnd: jest.fn(),
    onSetupStart,
    onSetupEnd,
  };
  const store = new InMemorySessionStore();
  const manager = new SetupManager({
    setups: new Map(setups.map((s) => [s.id, s])),
    store,
    applicationKey: "app",
    runSteps,
    reporter,
    isCanceled: () => opts.canceled?.value === true,
  });
  return { manager, runSteps, calls, onSetupStart, onSetupEnd, store };
}

describe("SetupManager", () => {
  it("runs a run-scoped setup once for three consumers", async () => {
    const { manager, runSteps, onSetupEnd } = build([setup("auth-default")]);

    const first = await manager.acquire("auth-default", { forScenarioId: "s1", fresh: false });
    const second = await manager.acquire("auth-default", { forScenarioId: "s2", fresh: false });
    const third = await manager.acquire("auth-default", { forScenarioId: "s3", fresh: false });

    expect(runSteps).toHaveBeenCalledTimes(1);
    expect([first.reused, second.reused, third.reused]).toEqual([false, true, true]);
    expect(second.state).toEqual(first.state);
    expect(onSetupEnd).toHaveBeenNthCalledWith(2, expect.objectContaining({ attempt: 0, reused: true, forScenarioId: "s2" }));
    expect(onSetupEnd).toHaveBeenCalledTimes(3);
  });

  it("ignores a stored scope: a setup with scope \"scenario\" is shared", async () => {
    const { manager, runSteps } = build([setup("project-exists", { scope: "scenario" })]);

    const first = await manager.acquire("project-exists", { forScenarioId: "s1", fresh: false });
    const second = await manager.acquire("project-exists", { forScenarioId: "s2", fresh: false });

    expect(runSteps).toHaveBeenCalledTimes(1);
    expect(second.reused).toBe(true);
    expect(second.state).toEqual(first.state);
  });

  it("runs a fresh setup once for every acquisition and does not cache it", async () => {
    const { manager, runSteps } = build([setup("project-exists")]);

    for (const id of ["s1", "s2", "s3"]) {
      const result = await manager.acquire("project-exists", { forScenarioId: id, fresh: true });
      expect(result.reused).toBe(false);
    }

    expect(runSteps).toHaveBeenCalledTimes(3);
    expect(manager.ranWithTeardown()).toEqual([]);
  });

  it("runs a run-scoped setup again for fresh and does not replace the cached state", async () => {
    const { manager, runSteps } = build([setup("auth-default")]);

    const original = await manager.acquire("auth-default", { forScenarioId: "s1", fresh: false });
    const fresh = await manager.acquire("auth-default", { forScenarioId: "s2", fresh: true });
    const later = await manager.acquire("auth-default", { forScenarioId: "s3", fresh: false });

    expect(runSteps).toHaveBeenCalledTimes(2);
    expect(fresh.reused).toBe(false);
    expect(later.reused).toBe(true);
    expect(later.state).toEqual(original.state);
  });

  it("runs a shared parent once and a fresh child once per consumer", async () => {
    const { manager, calls } = build(
      [setup("auth-default", { exports: ["login"] }), setup("project-exists", { from: "auth-default" })],
      { resources: { "auth-default": { login: "t" } } },
    );

    await manager.acquire("project-exists", { forScenarioId: "s1", fresh: true });
    await manager.acquire("project-exists", { forScenarioId: "s2", fresh: true });

    expect(calls.map((c) => c.setup.id)).toEqual(["auth-default", "project-exists", "project-exists"]);
    expect(calls[0].startFrom).toBeUndefined();
    expect(calls[1].startFrom?.exports).toEqual({ login: "t" });
    expect(calls[2].startFrom?.exports).toEqual({ login: "t" });
  });

  it("marks a setup failed after two failed attempts and throws at once on the next acquire", async () => {
    const { manager, runSteps, onSetupEnd } = build([setup("bad", { name: "Bad setup" })], { failures: { bad: 2 } });

    const error = await manager.acquire("bad", { forScenarioId: "s1", fresh: false }).catch((e) => e);
    expect(error).toBeInstanceOf(SetupFailedError);
    expect(error.setupId).toBe("bad");
    expect(error.message).toBe('Setup "Bad setup" failed: boom bad');
    expect(runSteps).toHaveBeenCalledTimes(2);
    expect(onSetupEnd).toHaveBeenCalledTimes(2);

    await expect(manager.acquire("bad", { forScenarioId: "s2", fresh: false })).rejects.toBeInstanceOf(SetupFailedError);
    expect(runSteps).toHaveBeenCalledTimes(2);
  });

  it("does not mark a setup failed when its second attempt passes", async () => {
    const { manager, runSteps, onSetupStart, onSetupEnd } = build([setup("flaky")], { failures: { flaky: 1 } });

    const result = await manager.acquire("flaky", { forScenarioId: "s1", fresh: false });

    expect(result.reused).toBe(false);
    expect(runSteps).toHaveBeenCalledTimes(2);
    expect(onSetupStart.mock.calls.map((c) => c[0].attempt)).toEqual([1, 2]);
    expect(onSetupEnd).toHaveBeenCalledTimes(2);
    expect(onSetupEnd.mock.calls[0][0]).toEqual(expect.objectContaining({ attempt: 1, ok: false, error: "boom flaky\nsecond line" }));
    expect(onSetupEnd.mock.calls[1][0]).toEqual(expect.objectContaining({ attempt: 2, ok: true }));
    await manager.acquire("flaky", { forScenarioId: "s2", fresh: false });
    expect(runSteps).toHaveBeenCalledTimes(2);
  });

  it("blocks a child when its parent cannot be brought up, without running the child", async () => {
    const { manager, runSteps } = build(
      [setup("auth-default"), setup("project-exists", { from: "auth-default" })],
      { failures: { "auth-default": 2 } },
    );

    const error = await manager.acquire("project-exists", { forScenarioId: "s1", fresh: false }).catch((e) => e);

    expect(error).toBeInstanceOf(SetupFailedError);
    expect(error.setupId).toBe("auth-default");
    expect(runSteps.mock.calls.map((c) => c[0].setup.id)).toEqual(["auth-default", "auth-default"]);
  });

  it("gives a consumer its parent's exports and its own, and not unlisted saves", async () => {
    const { manager } = build(
      [
        setup("auth-default", { exports: ["login"] }),
        setup("project-exists", { from: "auth-default", exports: ["projectId"] }),
      ],
      {
        resources: {
          "auth-default": { login: { token: "t" }, other: "not exported" },
          "project-exists": { projectId: 7, secret: "not exported" },
        },
      },
    );

    const { state } = await manager.acquire("project-exists", { forScenarioId: "s1", fresh: false });

    expect(state.exports).toEqual({ login: { token: "t" }, projectId: 7 });
  });

  it("carries browser state into a child and returns the child's own state", async () => {
    const parentState: SetupState = { exports: {}, sessionStorage: { "https://app": { a: "1" } } };
    const { manager, calls } = build(
      [setup("auth-default", { type: "ui" }), setup("project-exists", { from: "auth-default", type: "ui" })],
      { state: { "auth-default": parentState } },
    );

    const { state } = await manager.acquire("project-exists", { forScenarioId: "s1", fresh: false });

    expect(calls[1].startFrom?.sessionStorage).toEqual({ "https://app": { a: "1" } });
    expect(state.sessionStorage).toEqual({ "https://app": { a: "1" } });
  });

  it("runs the steps again after invalidate", async () => {
    const { manager, runSteps } = build([setup("auth-default")]);

    await manager.acquire("auth-default", { forScenarioId: "s1", fresh: false });
    manager.invalidate("auth-default");
    const again = await manager.acquire("auth-default", { forScenarioId: "s2", fresh: false });

    expect(runSteps).toHaveBeenCalledTimes(2);
    expect(again.reused).toBe(false);
  });

  it("invalidates the whole reused chain, parents included, so a stale parent runs again", async () => {
    const { manager, calls } = build([setup("parent"), setup("child", { from: "parent" })]);

    await manager.acquire("child", { forScenarioId: "s1", fresh: false });
    manager.invalidate("child");
    const again = await manager.acquire("child", { forScenarioId: "s2", fresh: false });

    expect(calls.map((c) => c.setup.id)).toEqual(["parent", "child", "parent", "child"]);
    expect(again.reused).toBe(false);
  });

  it("does not run a parent again after invalidating only an unrelated setup", async () => {
    const { manager, calls } = build([setup("parent"), setup("child", { from: "parent" }), setup("other")]);

    await manager.acquire("child", { forScenarioId: "s1", fresh: false });
    manager.invalidate("other");
    await manager.acquire("child", { forScenarioId: "s2", fresh: false });

    expect(calls.map((c) => c.setup.id)).toEqual(["parent", "child"]);
  });

  describe("a child built on a cached parent", () => {
    const kinds = (runSteps: jest.Mock) => runSteps.mock.calls.map(([a]) => `${a.kind}:${a.setup.id}`);
    const readyParent = () => [setup("parent", { ready: [STEP] }), setup("child", { from: "parent" })];

    it("checks the cached parent's ready steps before building on it", async () => {
      const { manager, runSteps } = build(readyParent());

      await manager.acquire("child", { forScenarioId: "s1", fresh: false });
      await manager.acquire("child", { forScenarioId: "s2", fresh: true });

      expect(kinds(runSteps)).toEqual(["setup:parent", "setup:child", "ready:parent", "setup:child"]);
      expect(runSteps.mock.calls[2][0].startFrom).toEqual(expect.objectContaining({ exports: {} }));
    });

    it("rebuilds the parent when its ready check fails, then builds the child on the rebuilt parent", async () => {
      const { manager, runSteps } = build(readyParent());

      await manager.acquire("child", { forScenarioId: "s1", fresh: false });
      runSteps.mockImplementationOnce(async () => {
        throw new Error("Apple Juice not visible");
      });
      const result = await manager.acquire("child", { forScenarioId: "s2", fresh: true });

      expect(result.reused).toBe(false);
      expect(kinds(runSteps)).toEqual([
        "setup:parent",
        "setup:child",
        "ready:parent",
        "setup:parent",
        "ready:parent",
        "setup:child",
      ]);
    });

    it("marks the parent failed when its ready check fails twice, and blocks later consumers of it", async () => {
      const { manager, runSteps } = build(readyParent());
      runSteps.mockImplementation(async (args) => {
        if (args.kind === "ready") throw new Error("basket empty\nmore");
        return { state: { exports: {} }, resources: {} };
      });

      await manager.acquire("child", { forScenarioId: "s0", fresh: false });
      const error = await manager.acquire("child", { forScenarioId: "s1", fresh: true }).catch((e) => e);
      expect(error).toBeInstanceOf(SetupFailedError);
      expect(error.setupId).toBe("parent");
      expect(error.message).toBe('Setup "parent" is not ready: basket empty');
      const callsAfterFailure = runSteps.mock.calls.length;

      await expect(manager.acquire("child", { forScenarioId: "s2", fresh: true })).rejects.toBeInstanceOf(SetupFailedError);
      expect(runSteps.mock.calls.length).toBe(callsAfterFailure);
    });

    it("does not check the ready steps of a parent that was built just now", async () => {
      const { manager, runSteps } = build(readyParent());

      await manager.acquire("child", { forScenarioId: "s1", fresh: false });

      expect(kinds(runSteps)).toEqual(["setup:parent", "setup:child"]);
    });

    it("does not rebuild a cached parent whose ready check passed when the child's first attempt fails", async () => {
      const { manager, runSteps } = build(readyParent(), { failures: { child: 1 } });

      await manager.acquire("parent", { forScenarioId: "s0", fresh: false });
      const result = await manager.acquire("child", { forScenarioId: "s1", fresh: false });

      expect(result.reused).toBe(false);
      expect(kinds(runSteps)).toEqual(["setup:parent", "ready:parent", "setup:child", "setup:child"]);
    });

    it("rebuilds a cached parent before a retry when the child's first attempt fails", async () => {
      const { manager, runSteps } = build([setup("parent"), setup("child", { from: "parent" })], {
        failures: { child: 1 },
      });

      await manager.acquire("parent", { forScenarioId: "s0", fresh: false });
      const result = await manager.acquire("child", { forScenarioId: "s1", fresh: false });

      expect(result.reused).toBe(false);
      expect(kinds(runSteps)).toEqual(["setup:parent", "setup:child", "setup:parent", "setup:child"]);
    });
  });

  it("refuses an acquire for a setup marked failed with markFailed", async () => {
    const { manager, runSteps } = build([setup("auth-default")]);

    manager.markFailed("auth-default", "Setup failed earlier");

    await expect(manager.acquire("auth-default", { forScenarioId: "s1", fresh: false })).rejects.toThrow(
      "Setup failed earlier",
    );
    expect(runSteps).not.toHaveBeenCalled();
  });

  it("lists only shared setups that ran and have teardown steps", async () => {
    const teardown = [STEP];
    const { manager } = build([
      setup("auth-default", { teardown }),
      setup("project-exists", { from: "auth-default", teardown }),
      setup("no-teardown"),
    ]);

    await manager.acquire("project-exists", { forScenarioId: "s1", fresh: true });
    await manager.acquire("no-teardown", { forScenarioId: "s1", fresh: false });
    await manager.acquire("auth-default", { forScenarioId: "s1", fresh: false });

    expect(manager.ranWithTeardown().map((r) => r.setupId)).toEqual(["auth-default"]);
  });

  it("lists shared teardowns children first, and keeps every run of a setup that was invalidated and re-run", async () => {
    const teardown = [STEP];
    let n = 0;
    // Every run of the parent exports the next number, so its two states can be told apart.
    const { manager } = build([setup("parent", { teardown, exports: ["n"] }), setup("child", { from: "parent", teardown })], {
      resources: { parent: { get n() { return ++n; } } },
    });

    await manager.acquire("child", { forScenarioId: "s1", fresh: false });
    manager.invalidate("child");
    await manager.acquire("child", { forScenarioId: "s2", fresh: false });

    expect(manager.ranWithTeardown().map((d) => [d.setupId, d.state.exports.n])).toEqual([
      ["child", 2],
      ["child", 1],
      ["parent", 2],
      ["parent", 1],
    ]);
  });

  it("does not list a fresh setup for teardown in the shared list", async () => {
    const { manager } = build([setup("auth-default", { teardown: [STEP] })]);

    await manager.acquire("auth-default", { forScenarioId: "s1", fresh: true });

    expect(manager.ranWithTeardown()).toEqual([]);
  });

  it("gives every consumer its own copy, so changing it does not leak into the cache or other consumers", async () => {
    const { manager } = build([setup("auth-default", { type: "ui", exports: ["login"] })], {
      resources: { "auth-default": { login: { token: "t" } } },
      state: { "auth-default": { exports: {}, sessionStorage: { "https://app": { a: "1" } } } },
    });

    const first = await manager.acquire("auth-default", { forScenarioId: "s1", fresh: false });
    (first.state.exports.login as { token: string }).token = "changed";
    first.state.sessionStorage!["https://app"].a = "changed";
    const second = await manager.acquire("auth-default", { forScenarioId: "s2", fresh: false });
    (second.state.exports.login as { token: string }).token = "changed again";
    const third = await manager.acquire("auth-default", { forScenarioId: "s3", fresh: false });

    expect(third.state.exports).toEqual({ login: { token: "t" } });
    expect(third.state.sessionStorage).toEqual({ "https://app": { a: "1" } });
  });

  it("lists a consumer's fresh acquisitions for teardown, once, and keeps the shared parents for the run", async () => {
    const teardown = [STEP];
    const { manager } = build([
      setup("auth-default", { teardown }),
      setup("org-exists", { from: "auth-default", teardown, exports: ["orgId"] }),
      setup("project-exists", { from: "org-exists", teardown }),
    ], { resources: { "org-exists": { orgId: 3 } } });

    await manager.acquire("project-exists", { forScenarioId: "s1", fresh: true });
    await manager.acquire("auth-default", { forScenarioId: "s2", fresh: true });

    expect(manager.takeConsumerTeardowns("s1").map((d) => d.setupId)).toEqual(["project-exists"]);
    expect(manager.takeConsumerTeardowns("s1")).toEqual([]);
    expect(manager.takeConsumerTeardowns("s2").map((d) => d.setupId)).toEqual(["auth-default"]);
    // The parents of a fresh child stay shared, so they are still due for run-level teardown, children first.
    const shared = manager.ranWithTeardown();
    expect(shared.map((d) => d.setupId)).toEqual(["org-exists", "auth-default"]);
    expect(shared[0].state.exports).toEqual({ orgId: 3 });
  });

  it("keeps a shared parent's teardown when its fresh child fails", async () => {
    const { manager } = build(
      [
        setup("org-exists", { teardown: [STEP] }),
        setup("project-exists", { from: "org-exists" }),
      ],
      { failures: { "project-exists": 2 } },
    );

    await expect(manager.acquire("project-exists", { forScenarioId: "s1", fresh: true })).rejects.toBeInstanceOf(
      SetupFailedError,
    );

    expect(manager.takeConsumerTeardowns("s1")).toEqual([]);
    expect(manager.ranWithTeardown().map((d) => d.setupId)).toEqual(["org-exists"]);
  });

  it("throws SetupFailedError for an unknown setup", async () => {
    const { manager } = build([]);

    await expect(manager.acquire("missing", { forScenarioId: "s1", fresh: false })).rejects.toBeInstanceOf(
      SetupFailedError,
    );
  });

  describe("mobile setups (no cache)", () => {
    const mobile = (id: string, extra: Partial<SetupSpec> = {}) => setup(id, { type: "mobile", ...extra } as Partial<SetupSpec>);

    it("rebuilds the whole chain for every consumer and never touches the store", async () => {
      const { manager, calls, store } = build(
        [mobile("login", { exports: ["token"] }), mobile("cart", { from: "login" })],
        { resources: { login: { token: "t" } } },
      );

      const getSpy = jest.spyOn(store, "get");
      const setSpy = jest.spyOn(store, "set");
      const first = await manager.acquire("cart", { forScenarioId: "s1", fresh: false });
      const second = await manager.acquire("cart", { forScenarioId: "s2", fresh: false });

      expect(calls.map((c) => `${c.kind}:${c.setup.id}`)).toEqual(["setup:login", "setup:cart", "setup:login", "setup:cart"]);
      expect(calls[1].startFrom?.exports).toEqual({ token: "t" });
      expect([first.reused, second.reused]).toEqual([false, false]);
      expect(first.state.exports).toEqual({ token: "t" });
      expect(getSpy).not.toHaveBeenCalled();
      expect(setSpy).not.toHaveBeenCalled();
      expect(manager.ranWithTeardown()).toEqual([]);
    });

    it("runs the leaf ready check once in the current context after the chain", async () => {
      const { manager, calls } = build([mobile("login"), mobile("cart", { from: "login", ready: [STEP] })]);

      await manager.acquire("cart", { forScenarioId: "s1", fresh: false });

      expect(calls.map((c) => `${c.kind}:${c.setup.id}`)).toEqual(["setup:login", "setup:cart", "ready:cart"]);
      expect(calls[2].inCurrentContext).toBe(true);
    });

    it("retries the whole chain once when a setup fails, then succeeds", async () => {
      const { manager, calls } = build([mobile("login"), mobile("cart", { from: "login" })], { failures: { cart: 1 } });

      const result = await manager.acquire("cart", { forScenarioId: "s1", fresh: false });

      expect(result.reused).toBe(false);
      expect(calls.map((c) => `${c.setup.id}#${c.attempt}`)).toEqual(["login#1", "cart#1", "login#2", "cart#2"]);
    });

    it("retries the whole chain when the ready check fails, and blocks only that consumer after a second failure", async () => {
      const { manager, calls } = build([mobile("login"), mobile("cart", { from: "login", ready: [STEP] })], {
        readyFailures: { cart: 2 },
      });
      const result = await manager.acquire("cart", { forScenarioId: "s1", fresh: false }).catch((e) => e);

      expect(result).toBeInstanceOf(SetupFailedError);
      expect(calls.map((c) => `${c.kind}:${c.setup.id}`)).toEqual([
        "setup:login", "setup:cart", "ready:cart", "setup:login", "setup:cart", "ready:cart",
      ]);
      // the clean-start contract: the root call of every attempt has no startFrom
      expect(calls.filter((c) => c.kind === "setup" && c.setup.id === "login").map((c) => c.startFrom)).toEqual([undefined, undefined]);

      // a later consumer rebuilds and passes: nothing was marked failed for the run
      const next = await manager.acquire("cart", { forScenarioId: "s2", fresh: false });
      expect(next.reused).toBe(false);
    });

    it("recovers when the ready check fails once", async () => {
      const { manager, calls } = build([mobile("login"), mobile("cart", { from: "login", ready: [STEP] })], {
        readyFailures: { cart: 1 },
      });
      await manager.acquire("cart", { forScenarioId: "s1", fresh: false });
      expect(calls.map((c) => `${c.kind}:${c.setup.id}#${c.attempt}`)).toEqual([
        "setup:login#1", "setup:cart#1", "ready:cart#1", "setup:login#2", "setup:cart#2", "ready:cart#2",
      ]);
    });

    it("reports a failed ready check as a failed attempt of the leaf (one setup.end per setup per attempt)", async () => {
      const { manager, onSetupEnd, onSetupStart } = build([mobile("login"), mobile("cart", { from: "login", ready: [STEP] })], {
        readyFailures: { cart: 1 },
      });
      await manager.acquire("cart", { forScenarioId: "s1", fresh: false });

      expect(onSetupStart.mock.calls.map(([a]) => `${a.setupId}#${a.attempt}`)).toEqual(["login#1", "cart#1", "login#2", "cart#2"]);
      expect(onSetupEnd.mock.calls.map(([a]) => `${a.setupId}#${a.attempt}:${a.ok}`)).toEqual([
        "login#1:true", "cart#1:false", "login#2:true", "cart#2:true",
      ]);
      expect(onSetupEnd.mock.calls[1][0]).toMatchObject({ error: 'Setup "cart" is not ready: not ready cart', reused: false, forScenarioId: "s1" });
    });

    it("blocks with an 'is not ready' message when the ready check fails twice", async () => {
      const { manager } = build([mobile("cart", { ready: [STEP] })], { readyFailures: { cart: 2 } });
      const error = await manager.acquire("cart", { forScenarioId: "s1", fresh: false }).catch((e) => e);
      expect(error).toBeInstanceOf(SetupFailedError);
      expect(error).toMatchObject({ setupId: "cart", message: 'Setup "cart" is not ready: not ready cart' });
    });

    it("passes the chain attempt to the ready check", async () => {
      const { manager, calls } = build([mobile("cart", { ready: [STEP] })], { readyFailures: { cart: 1 } });
      await manager.acquire("cart", { forScenarioId: "s1", fresh: false });
      expect(calls.filter((c) => c.kind === "ready").map((c) => c.attempt)).toEqual([1, 2]);
    });

    it("stops at once when the run is canceled: no second attempt and no events after the cancel", async () => {
      const canceled = { value: false, onCall: (args: RunStepsArgs) => { if (args.setup.id === "cart") canceled.value = true; } };
      const { manager, calls, onSetupEnd, onSetupStart } = build([mobile("login"), mobile("cart", { from: "login" })], {
        failures: { cart: 1 },
        canceled,
      });

      await expect(manager.acquire("cart", { forScenarioId: "s1", fresh: false })).rejects.not.toBeInstanceOf(SetupFailedError);

      expect(calls.map((c) => `${c.setup.id}#${c.attempt}`)).toEqual(["login#1", "cart#1"]);
      expect(onSetupStart).toHaveBeenCalledTimes(2);
      // login ended before the cancel; the canceled cart attempt reports nothing
      expect(onSetupEnd.mock.calls.map(([a]) => `${a.setupId}#${a.attempt}`)).toEqual(["login#1"]);
    });

    it("stops when the cancel arrives as a RunCanceledError from the ready check", async () => {
      const { RunCanceledError } = await import("./run-cancellation");
      const { manager, calls, onSetupEnd } = build([mobile("cart", { ready: [STEP] })], {
        canceled: { value: false, onCall: (args) => { if (args.kind === "ready") throw new RunCanceledError(); } },
      });
      await expect(manager.acquire("cart", { forScenarioId: "s1", fresh: false })).rejects.toBeInstanceOf(RunCanceledError);
      expect(calls.map((c) => c.kind)).toEqual(["setup", "ready"]);
      expect(onSetupEnd).not.toHaveBeenCalled();
    });

    it("gives teardowns in reverse chain order, including those of earlier attempts, once per consumer", async () => {
      const { manager } = build(
        [mobile("login", { teardown: [STEP] }), mobile("cart", { from: "login", teardown: [STEP] })],
        { failures: { cart: 1 } },
      );

      await manager.acquire("cart", { forScenarioId: "s1", fresh: false });

      expect(manager.takeConsumerTeardowns("s1").map((d) => d.setupId)).toEqual(["cart", "login", "login"]);
      expect(manager.takeConsumerTeardowns("s1")).toEqual([]);
      expect(manager.ranWithTeardown()).toEqual([]);
    });

    it("keeps the teardowns of the setups that ran when the chain fails for good", async () => {
      const { manager } = build(
        [mobile("login", { teardown: [STEP] }), mobile("cart", { from: "login" })],
        { failures: { cart: 2 } },
      );

      await expect(manager.acquire("cart", { forScenarioId: "s1", fresh: false })).rejects.toBeInstanceOf(SetupFailedError);

      expect(manager.takeConsumerTeardowns("s1").map((d) => d.setupId)).toEqual(["login", "login"]);
    });

    it("leaves web setups cached", async () => {
      const { manager, runSteps } = build([setup("auth")]);
      await manager.acquire("auth", { forScenarioId: "s1", fresh: false });
      await manager.acquire("auth", { forScenarioId: "s2", fresh: false });
      expect(runSteps).toHaveBeenCalledTimes(1);
    });
  });
});
