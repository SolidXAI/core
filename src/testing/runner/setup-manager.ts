import type { SetupSpec, StepBlock } from "../contracts/testing-metadata.types";
import type { Reporter } from "../reporter/reporter.types";
import { RunCanceledError } from "./run-cancellation";
import { setupChain, setupHash } from "./setup-graph";
import type { SessionKey, SessionStore, SetupState } from "./session-store";

export class SetupFailedError extends Error {
  constructor(
    readonly setupId: string,
    message: string,
  ) {
    super(message);
    this.name = "SetupFailedError";
  }
}

export interface SetupManagerDeps {
  /** Valid setups only, keyed by id (the first setup with an id wins). */
  setups: Map<string, SetupSpec>;
  store: SessionStore;
  applicationKey: string;
  /** Runs a setup's (or teardown's, or ready's) steps. Supplied by run-independent.ts. */
  runSteps: (args: {
    kind: "setup" | "ready" | "teardown";
    setup: SetupSpec;
    steps: StepBlock[];
    attempt: number;
    forScenarioId: string;
    /** State to start from: a new context seeded with it (ui/mixed) and a resource store seeded with its exports. */
    startFrom?: SetupState;
    /** For kind "ready": run in the consumer's already-open context instead of a new one. */
    inCurrentContext?: boolean;
  }) => Promise<{ state?: SetupState; resources: Record<string, unknown> }>;
  reporter: Reporter;
  /** True once the run was canceled: the mobile (uncached) chain then stops at once, with no second attempt and no events. */
  isCanceled?: () => boolean;
}

export interface AcquireResult {
  /** A private copy: the consumer may change it without affecting the cached state or any other consumer. */
  state: SetupState;
  reused: boolean;
  durationMs: number;
}

/** A setup acquisition whose teardown is due, with the state to run teardown from. */
export interface TeardownDue {
  setupId: string;
  state: SetupState;
}

/** A mobile ready check that failed (its message already reads `Setup "x" is not ready: ...`). */
class ReadyFailedError extends Error {}

const MAX_ATTEMPTS = 2;
const ENVIRONMENT_KEY = "default";

/** One instance per run. Runs setups, caches their state and answers "give me the state for this consumer". */
export class SetupManager {
  private readonly hashes = new Map<string, string>();
  private readonly failed = new Map<string, string>();
  /**
   * Shared setups that ran and have teardown steps, in the order each first ran (a parent always before its
   * children), with every state they ran to: one per run, so a re-run after a failed ready check does not lose the
   * earlier run's teardown.
   */
  private readonly pendingTeardown = new Map<string, SetupState[]>();
  /** Per consumer: fresh acquisitions that have teardown steps. */
  private readonly consumerTeardowns = new Map<string, TeardownDue[]>();

  constructor(private readonly deps: SetupManagerDeps) {
    for (const id of deps.setups.keys()) this.hashes.set(id, setupHash(id, deps.setups));
  }

  /** State for a consumer. Throws SetupFailedError when the setup (or a parent) cannot be brought up. */
  async acquire(
    setupId: string,
    opts: { forScenarioId: string; fresh: boolean },
  ): Promise<AcquireResult> {
    const failure = this.failed.get(setupId);
    if (failure !== undefined) throw new SetupFailedError(setupId, failure);

    const setup = this.requireSetup(setupId);
    // Mobile app state cannot be copied or cached: every consumer rebuilds the whole chain.
    if (setup.type === "mobile") return this.acquireUncached(setup, opts.forScenarioId);
    const key = this.keyFor(setup);
    const { forScenarioId } = opts;

    if (!opts.fresh) {
      const cached = this.deps.store.get(key);
      if (cached !== undefined) {
        this.deps.reporter.onSetupEnd?.({
          setupId,
          attempt: 0,
          ok: true,
          durationMs: 0,
          reused: true,
          forScenarioId,
        });
        return { state: cloneState(cached), reused: true, durationMs: 0 };
      }
    }

    // A parent failure rethrows: the consumer is blocked by the parent, the parent is already marked failed.
    let parent =
      setup.from !== undefined ? await this.acquireParent(setup.from, forScenarioId) : undefined;

    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      this.deps.reporter.onSetupStart?.({ setupId, attempt, forScenarioId });
      const attemptStarted = Date.now();
      let result: Awaited<ReturnType<SetupManagerDeps["runSteps"]>>;
      try {
        result = await this.deps.runSteps({
          kind: "setup",
          setup,
          steps: setup.steps,
          attempt,
          forScenarioId,
          startFrom: parent?.state,
        });
      } catch (error) {
        lastError = error;
        this.deps.reporter.onSetupEnd?.({
          setupId,
          attempt,
          ok: false,
          durationMs: Date.now() - attemptStarted,
          error: messageOf(error),
          reused: false,
          forScenarioId,
        });
        // A failure built on a cached parent that has no ready check may be the parent's fault (its state went
        // stale, and nothing can tell): rebuild it before the retry, so the retry does not start from the same state.
        // A parent whose ready check just passed is known good, and rebuilding it would repeat its changes (a second
        // item in the basket).
        if (
          attempt < MAX_ATTEMPTS &&
          setup.from !== undefined &&
          parent?.reused &&
          (this.deps.setups.get(setup.from)?.ready?.length ?? 0) === 0
        ) {
          this.invalidate(setup.from);
          parent = await this.acquireParent(setup.from, forScenarioId);
        }
        continue;
      }
      this.deps.reporter.onSetupEnd?.({
        setupId,
        attempt,
        ok: true,
        durationMs: Date.now() - attemptStarted,
        reused: false,
        forScenarioId,
      });

      const exports: Record<string, unknown> = { ...parent?.state.exports };
      for (const name of setup.exports ?? []) {
        if (name in result.resources) exports[name] = result.resources[name];
      }
      // Browser state from the parent carries over when this setup did not change it.
      const state: SetupState = {
        storageState: result.state?.storageState ?? parent?.state.storageState,
        sessionStorage: result.state?.sessionStorage ?? parent?.state.sessionStorage,
        exports,
      };

      const hasTeardown = (setup.teardown?.length ?? 0) > 0;
      if (!opts.fresh) {
        this.deps.store.set(key, cloneState(state));
        if (hasTeardown) {
          const states = this.pendingTeardown.get(setupId) ?? [];
          states.push(cloneState(state));
          this.pendingTeardown.set(setupId, states);
        }
      } else if (hasTeardown) {
        const due = this.consumerTeardowns.get(forScenarioId) ?? [];
        due.push({ setupId, state: cloneState(state) });
        this.consumerTeardowns.set(forScenarioId, due);
      }
      return { state: cloneState(state), reused: false, durationMs: Date.now() - attemptStarted };
    }

    const message = `Setup "${setup.name}" failed: ${firstLine(messageOf(lastError))}`;
    this.markFailed(setupId, message);
    throw new SetupFailedError(setupId, message);
  }

  /**
   * No-cache mode (mobile setups). Runs the whole `from` chain, root first, each setup starting from the exports of the
   * one before it, then the leaf's `ready` check in the same session (`inCurrentContext`). Never reads or writes the
   * store. A failure anywhere (a setup or the ready check) retries the whole chain once (MAX_ATTEMPTS): the caller's
   * runSteps must start each attempt from a clean app. A second failure throws SetupFailedError for this consumer only
   * (the setup is not marked failed for the run). Teardowns of every setup that ran, in every attempt, go to
   * takeConsumerTeardowns(forScenarioId), newest first (reverse chain order).
   */
  private async acquireUncached(leaf: SetupSpec, forScenarioId: string): Promise<AcquireResult> {
    const chain = setupChain(leaf.id, this.deps.setups).map((id) => this.requireSetup(id));
    let lastError: unknown;
    let failedSetup = leaf;
    const canceled = (error?: unknown) => error instanceof RunCanceledError || this.deps.isCanceled?.() === true;
    // The leaf's setup.end waits for its ready check, so a ready failure is visible as a failed attempt of the leaf.
    const hasReady = (leaf.ready?.length ?? 0) > 0;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (canceled()) throw new RunCanceledError();
      const attemptStarted = Date.now();
      let state: SetupState | undefined;
      let current = leaf;
      let currentStarted = attemptStarted;
      try {
        for (const setup of chain) {
          current = setup;
          if (canceled()) throw new RunCanceledError();
          this.deps.reporter.onSetupStart?.({ setupId: setup.id, attempt, forScenarioId });
          const stepStarted = (currentStarted = Date.now());
          let result: Awaited<ReturnType<SetupManagerDeps["runSteps"]>>;
          try {
            result = await this.deps.runSteps({
              kind: "setup",
              setup,
              steps: setup.steps,
              attempt,
              forScenarioId,
              startFrom: state,
            });
          } catch (error) {
            // A canceled run reports nothing more.
            if (canceled(error)) throw error;
            this.deps.reporter.onSetupEnd?.({
              setupId: setup.id,
              attempt,
              ok: false,
              durationMs: Date.now() - stepStarted,
              error: messageOf(error),
              reused: false,
              forScenarioId,
            });
            throw error;
          }
          if (canceled()) throw new RunCanceledError();
          if (!(setup === leaf && hasReady)) {
            this.deps.reporter.onSetupEnd?.({
              setupId: setup.id,
              attempt,
              ok: true,
              durationMs: Date.now() - stepStarted,
              reused: false,
              forScenarioId,
            });
          }
          const exports: Record<string, unknown> = { ...state?.exports };
          for (const name of setup.exports ?? []) {
            if (name in result.resources) exports[name] = result.resources[name];
          }
          state = {
            storageState: result.state?.storageState ?? state?.storageState,
            sessionStorage: result.state?.sessionStorage ?? state?.sessionStorage,
            exports,
          };
          if ((setup.teardown?.length ?? 0) > 0) {
            const due = this.consumerTeardowns.get(forScenarioId) ?? [];
            due.push({ setupId: setup.id, state: cloneState(state) });
            this.consumerTeardowns.set(forScenarioId, due);
          }
        }
        // The leaf's ready check, in the same app session the chain just built.
        current = leaf;
        if (hasReady && state !== undefined) {
          try {
            await this.runReadyCheck(leaf, state, forScenarioId, true, attempt);
          } catch (error) {
            if (canceled(error)) throw error;
            const message = `Setup "${leaf.name}" is not ready: ${firstLine(messageOf(error))}`;
            this.deps.reporter.onSetupEnd?.({
              setupId: leaf.id,
              attempt,
              ok: false,
              durationMs: Date.now() - currentStarted,
              error: message,
              reused: false,
              forScenarioId,
            });
            throw new ReadyFailedError(message);
          }
          this.deps.reporter.onSetupEnd?.({
            setupId: leaf.id,
            attempt,
            ok: true,
            durationMs: Date.now() - currentStarted,
            reused: false,
            forScenarioId,
          });
        }
        return { state: cloneState(state as SetupState), reused: false, durationMs: Date.now() - attemptStarted };
      } catch (error) {
        if (canceled(error)) throw error instanceof RunCanceledError ? error : new RunCanceledError();
        lastError = error;
        failedSetup = current;
      }
    }
    if (lastError instanceof ReadyFailedError) throw new SetupFailedError(leaf.id, lastError.message);
    throw new SetupFailedError(leaf.id, `Setup "${failedSetup.name}" failed: ${firstLine(messageOf(lastError))}`);
  }

  /**
   * A parent a child is about to build on. A parent taken from the cache must pass its `ready` check first: a setup
   * that changed server-side data (an emptied basket, say) leaves a cached browser state that looks valid but is not.
   * When the check fails, the parent (and its ancestors) is rebuilt and checked once more; a second failure marks the
   * parent failed for the run.
   */
  private async acquireParent(parentId: string, forScenarioId: string): Promise<AcquireResult> {
    const parentSetup = this.requireSetup(parentId);
    const parent = await this.acquire(parentId, { forScenarioId, fresh: false });
    if (!parent.reused || (parentSetup.ready?.length ?? 0) === 0) return parent;

    try {
      await this.runReadyCheck(parentSetup, parent.state, forScenarioId);
      return parent;
    } catch {
      this.invalidate(parentId);
    }

    const rebuilt = await this.acquire(parentId, { forScenarioId, fresh: false });
    try {
      await this.runReadyCheck(parentSetup, rebuilt.state, forScenarioId);
      return rebuilt;
    } catch (error) {
      const message = `Setup "${parentSetup.name}" is not ready: ${firstLine(messageOf(error))}`;
      this.markFailed(parentId, message);
      throw new SetupFailedError(parentId, message);
    }
  }

  private async runReadyCheck(
    setup: SetupSpec,
    startFrom: SetupState,
    forScenarioId: string,
    inCurrentContext?: boolean,
    attempt = 1,
  ): Promise<void> {
    await this.deps.runSteps({
      kind: "ready",
      setup,
      steps: setup.ready ?? [],
      attempt,
      forScenarioId,
      startFrom,
      inCurrentContext,
    });
  }

  /**
   * Drop a shared setup's cached state, and its parents', so the next acquire runs them again (used after a
   * failed ready check: the consumer's state was built on the whole chain, and a stale parent session would break
   * the re-run too).
   */
  invalidate(setupId: string): void {
    const seen = new Set<string>();
    for (let id: string | undefined = setupId; id !== undefined && !seen.has(id); ) {
      seen.add(id);
      const setup = this.deps.setups.get(id);
      if (setup === undefined) return;
      this.deps.store.delete(this.keyFor(setup));
      id = setup.from;
    }
  }

  /** Mark a setup failed for the rest of the run; later acquires throw at once. */
  markFailed(setupId: string, error: string): void {
    this.failed.set(setupId, error);
  }

  /**
   * Shared setups that ran in this run and have teardown steps, with the state to run teardown from: children
   * before their parents, and for a setup that ran more than once (re-run after a failed ready check) one entry per
   * run, newest first.
   */
  ranWithTeardown(): TeardownDue[] {
    return Array.from(this.pendingTeardown)
      .reverse()
      .flatMap(([setupId, states]) => [...states].reverse().map((state) => ({ setupId, state: cloneState(state) })));
  }

  /**
   * Fresh acquisitions made for this consumer that have teardown steps, newest first (children before their parents).
   * Includes acquisitions made before a later setup in the chain failed. Clears the list: call it once per consumer,
   * right after the consumer (R8).
   */
  takeConsumerTeardowns(forScenarioId: string): TeardownDue[] {
    const due = this.consumerTeardowns.get(forScenarioId) ?? [];
    this.consumerTeardowns.delete(forScenarioId);
    return due.reverse();
  }

  private requireSetup(setupId: string): SetupSpec {
    const setup = this.deps.setups.get(setupId);
    if (setup === undefined) throw new SetupFailedError(setupId, `Unknown setup "${setupId}"`);
    return setup;
  }

  private keyFor(setup: SetupSpec): SessionKey {
    return {
      applicationKey: this.deps.applicationKey,
      environmentKey: ENVIRONMENT_KEY,
      setupId: setup.id,
      setupHash: this.hashes.get(setup.id) ?? setupHash(setup.id, this.deps.setups),
    };
  }
}

/** Deep copy, so no consumer shares a mutable object (exports, storage state) with the cache or another consumer. */
function cloneState(state: SetupState): SetupState {
  return structuredClone(state);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string): string {
  return text.split("\n")[0];
}
