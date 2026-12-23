import type { TestContext, StepPhase } from "../contracts/runtime-context.types";
import type { OpStep, ScenarioSpec, StepBlock } from "../contracts/testing-metadata.types";
import { interpolateDeep } from "./interpolation";
import { normalizeBlock } from "./normalize-steps";
import { StepRegistry } from "./step-registry";
import { scenarioNeedsMobile } from "../runner/lifecycle";
import { withTimeout } from "./timeout";
import { MAX_RUN_RETRIES } from "../runner/resolve-retries";

/**
 * Path of a step inside `scenario.steps`, matching the file layout so a consumer can
 * patch the exact step: `steps[2]`, `steps[3].when`, `steps[5].then[1]`.
 */
export function stepPathFor(block: StepBlock, blockIndex: number, stepIndex: number, root = "steps"): string {
  const base = `${root}[${blockIndex}]`;
  if ("given" in block) return `${base}.given`;
  if ("when" in block) return `${base}.when`;
  if ("and" in block) return `${base}.and`;
  if ("then" in block) {
    return Array.isArray(block.then) ? `${base}.then[${stepIndex}]` : `${base}.then`;
  }
  return base;
}

/**
 * Steps that run before a scenario's own, as part of that scenario's report: bringing a phone back to its start screen,
 * or logging in again, so the scenario does not depend on what ran before it. They keep the scenario they come from
 * (`scenario.id`, and `steps[n]` paths inside it), so a heal found in them can be applied to that scenario's file.
 */
export interface ScenarioSetup {
  /** What the steps are for, reported with each one: "reset", "login". */
  kind: string;
  scenario: ScenarioSpec;
  /** Resolved secret values for the steps' `${secret:...}` tokens. */
  secrets?: Record<string, any>;
}

/**
 * `step` with the scenario's step timeout, unless it sets its own. Browser and device steps take it as their wait
 * (`with.timeoutMs`, which their Playwright and Appium calls use); any other step is cut off after it.
 */
function withStepTimeout(step: OpStep, stepTimeoutMs?: number): OpStep {
  if (typeof stepTimeoutMs !== "number" || !Number.isFinite(stepTimeoutMs) || stepTimeoutMs <= 0) return step;
  if (step.timeoutMs !== undefined || step.with?.timeoutMs !== undefined) return step;
  if (step.op.startsWith("ui.") || step.op.startsWith("mobile.")) {
    return { ...step, with: { ...(step.with ?? {}), timeoutMs: stepTimeoutMs } };
  }
  return { ...step, timeoutMs: stepTimeoutMs };
}

/** A device lookup slower than this is reported with its step. */
const SLOW_CALL_REPORT_MS = 2000;

export class TestingEngine {
  private readonly registry: StepRegistry;
  private readonly defaults?: { timeoutMs?: number; retries?: number; retriesOverride?: boolean };
  private readonly shouldRetry?: (error: unknown) => boolean;

  /**
   * `shouldRetry`, when given, is asked after a failed attempt that has retries left; returning false ends the scenario
   * with that failure (a canceled run, an error that is not a test failure).
   */
  constructor(
    registry: StepRegistry,
    defaults?: { timeoutMs?: number; retries?: number; retriesOverride?: boolean },
    shouldRetry?: (error: unknown) => boolean,
  ) {
    this.registry = registry;
    this.defaults = defaults;
    this.shouldRetry = shouldRetry;
  }

  /**
   * `beforeRetry`, when given, is called before every attempt after the first and returns the context base for that
   * attempt, so a retry can start from the same clean state as the first attempt (a new browser context and variable
   * store) instead of whatever the failed attempt left behind. An error it throws ends the scenario with that error.
   */
  async runScenario(
    scenario: ScenarioSpec,
    ctxBase: Omit<TestContext, "scenarioId" | "scenarioType" | "params">,
    setup: ScenarioSetup[] = [],
    beforeRetry?: (attempt: number) => Promise<Omit<TestContext, "scenarioId" | "scenarioType" | "params">>,
  ): Promise<void> {
    // A retries value set for the whole run (retriesOverride) wins over the scenario's own; a scenario's own is capped at 3.
    const retries = this.defaults?.retriesOverride && this.defaults.retries !== undefined
      ? this.defaults.retries
      : Math.min(MAX_RUN_RETRIES, scenario.retries ?? this.defaults?.retries ?? 0);
    const maxAttempts = Math.max(0, retries) + 1;
    const scenarioTimeoutMs =
      scenario.timeoutMs ?? this.defaults?.timeoutMs;

    let attemptBase = ctxBase;
    let firstError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (attempt > 1 && beforeRetry) {
        try {
          attemptBase = await beforeRetry(attempt);
        } catch (err) {
          // The failed attempt was held back by reporters as "will retry"; this is the scenario's final result.
          const r = ctxBase.reporter;
          r.onScenarioStart(scenario);
          r.onScenarioEnd(scenario, { ok: false, error: err, durationMs: 0, attempt });
          throw err;
        }
      }
      const ctx: TestContext = {
        ...attemptBase,
        scenarioId: scenario.id,
        scenarioType: scenario.type,
        params: scenario.params ?? {},
      };

      const reporter = ctx.reporter;
      const scenarioStart = Date.now();
      let scenarioError: unknown;

      reporter.onScenarioStart(scenario);
      // Start a clean capture window for this scenario (UI adapter buffers console/network
      // events; they're only flushed to the reporter if the scenario fails below).
      ctx.ui?.resetCapture();
      const usesMobile = scenarioNeedsMobile(scenario) && !!ctx.mobile?.isStarted();
      let willRetry = false;

      try {
        // Inside the try so a failure here still ends the scenario (a held-back retried attempt needs its final end).
        if (usesMobile) await ctx.mobile?.resetCapture();
        const execute = async () => {
          for (const part of setup) {
            await this.runSetup(part, ctx);
          }
          for (const [blockIndex, block] of scenario.steps.entries()) {
            const normalized = normalizeBlock(block);
            for (const [stepIndex, step] of normalized.steps.entries()) {
              await this.runStep(normalized.phase, step, ctx, stepPathFor(block, blockIndex, stepIndex), undefined, scenario.stepTimeoutMs);
            }
          }
        };

        if (scenarioTimeoutMs !== undefined) {
          await withTimeout(
            execute(),
            scenarioTimeoutMs,
            `Scenario timeout after ${scenarioTimeoutMs}ms: "${scenario.id}"`,
          );
        } else {
          await execute();
        }
      } catch (err: any) {
        scenarioError = err;
      } finally {
        // On failure, flush the UI adapter's captured artifacts (console + network) BEFORE
        // onScenarioEnd — the lifecycle reporter snapshots the attached artifacts inside
        // onScenarioEnd. No page (e.g. API scenarios) → nothing captured.
        if (scenarioError && ctx.ui?.page && reporter.attach) {
          try {
            const artifacts = await ctx.ui.collectFailureArtifacts();
            for (const a of artifacts) {
              reporter.attach({
                scenarioId: ctx.scenarioId,
                name: a.name,
                contentType: a.contentType,
                data: a.data,
              });
            }
          } catch {
            // Artifact capture is best-effort; never let it mask the scenario error.
          }
        }

        // Same for a mobile scenario: device log and a screenshot of the failing screen.
        if (scenarioError && usesMobile && reporter.attach) {
          try {
            const artifacts = (await ctx.mobile?.collectFailureArtifacts()) ?? [];
            for (const a of artifacts) {
              reporter.attach({
                scenarioId: ctx.scenarioId,
                name: a.name,
                contentType: a.contentType,
                data: a.data,
              });
            }
          } catch {
            // Best-effort, like the UI artifacts above.
          }
        }

        const durationMs = Date.now() - scenarioStart;
        // Decided here so the reporter can hold back a failed attempt that is about to be retried.
        willRetry = !!scenarioError && attempt < maxAttempts && (this.shouldRetry?.(scenarioError) ?? true);
        if (scenarioError && attempt === 1) firstError = scenarioError;
        // Only browser and mobile scenarios are in a run video: an API scenario shows nothing in it, so it gets no place there.
        const mark = {
          scenarioId: scenario.id,
          name: scenario.name,
          attempt,
          ok: !scenarioError,
          startedAt: scenarioStart,
          endedAt: scenarioStart + durationMs,
        };
        if (scenario.type === "ui") ctx.ui?.recordScenario(mark);
        else if (scenario.type === "mobile") ctx.mobile?.recordScenario(mark);
        // Heals found by a setup's, ready check's or teardown's steps belong to that setup (owner `setup:<id>`), never to
        // the scenario, whose own steps[i] they do not address.
        const heals = [...(ctx.ui?.getHeals() ?? []), ...(ctx.mobile?.getHeals() ?? [])].filter(
          (heal) => !heal.scenarioId.startsWith("setup:"),
        );
        reporter.onScenarioEnd(scenario, {
          ok: !scenarioError,
          error: scenarioError,
          durationMs,
          ...(heals.length ? { heals } : {}),
          ...(maxAttempts > 1 ? { attempt } : {}),
          ...(willRetry ? { willRetry: true } : {}),
          ...(!scenarioError && attempt > 1 ? { passedOnRetry: true, firstError } : {}),
        });
      }

      if (!scenarioError) {
        return;
      }

      // Same decision the reporter was given: a held-back attempt must be followed by another attempt.
      if (!willRetry) {
        throw scenarioError;
      }
    }
  }

  /**
   * Runs `steps` in `ctx` without reporting a scenario start or end, so setups, ready checks and teardowns reuse the
   * step machinery. Each step is reported with `setup: label` under `scenarioId: ownerId`. Throws the first step's
   * error (naming the step), and stops there.
   *
   * Step paths name their block: `ready[i]` for a ready check, `teardown[i]` for a teardown and `steps[i]` for
   * anything else (a setup's own steps). `healOwnerId`, when given, is the owner heals found by these steps are
   * attributed to (a setup's `setup:<id>`), even when `ownerId` is a consumer scenario, as it is for ready steps.
   */
  async runSteps(steps: StepBlock[], ctx: TestContext, label: string, ownerId: string, healOwnerId?: string): Promise<void> {
    const partCtx: TestContext = { ...ctx, scenarioId: ownerId, ...(healOwnerId ? { healOwnerId } : {}) };
    const root = label === "ready" ? "ready" : label === "teardown" ? "teardown" : "steps";
    for (const [blockIndex, block] of steps.entries()) {
      const normalized = normalizeBlock(block);
      for (const [stepIndex, step] of normalized.steps.entries()) {
        const stepPath = stepPathFor(block, blockIndex, stepIndex, root);
        try {
          await this.runStep(normalized.phase, step, partCtx, stepPath, label);
        } catch (err: any) {
          const failure = new Error(`${label} failed at ${stepPath}: ${err?.message ?? err}`);
          (failure as Error & { cause?: unknown }).cause = err;
          throw failure;
        }
      }
    }
  }

  /** Runs one setup part's steps in the part's own scenario context, and names the part when one of them fails. */
  private async runSetup(part: ScenarioSetup, ctx: TestContext): Promise<void> {
    const partCtx: TestContext = {
      ...ctx,
      scenarioId: part.scenario.id,
      scenarioType: part.scenario.type,
      params: part.scenario.params ?? {},
      secrets: part.secrets,
    };
    for (const [blockIndex, block] of part.scenario.steps.entries()) {
      const normalized = normalizeBlock(block);
      for (const [stepIndex, step] of normalized.steps.entries()) {
        const stepPath = stepPathFor(block, blockIndex, stepIndex);
        try {
          await this.runStep(normalized.phase, step, partCtx, stepPath, part.kind, part.scenario.stepTimeoutMs);
        } catch (err: any) {
          const failure = new Error(`Setup "${part.kind}" (scenario "${part.scenario.id}") failed at ${stepPath}: ${err?.message ?? err}`);
          (failure as Error & { cause?: unknown }).cause = err;
          throw failure;
        }
      }
    }
  }

  // Interpolates the step, except the `with` fields its op takes as written (StepOptions.rawWith).
  private resolveStep(step: OpStep, ctx: TestContext): OpStep {
    const raw = this.registry
      .rawWithFields(step.op)
      .filter((field) => step.with && typeof step.with === "object" && field in step.with);
    if (!raw.length) {
      return interpolateDeep(step, ctx);
    }
    const rest = { ...step.with };
    for (const field of raw) delete rest[field];
    const resolved = interpolateDeep({ ...step, with: rest }, ctx);
    const kept = Object.fromEntries(raw.map((field) => [field, step.with![field]]));
    return { ...resolved, with: { ...resolved.with, ...kept } };
  }

  /**
   * Run one step exactly as a scenario would: interpolate, dispatch, honor `timeoutMs`
   * (the step's own, else the scenario's `stepTimeoutMs`), store `saveAs`, and report
   * start/end. Throws the step's error.
   */
  async runStep(
    phase: StepPhase,
    step: OpStep,
    ctx: TestContext,
    stepPath?: string,
    setup?: string,
    stepTimeoutMs?: number,
  ): Promise<unknown> {
    const reporter = ctx.reporter;
    const stepStart = Date.now();
    let stepError: unknown;
    let resolvedStep: OpStep | undefined;
    let result: unknown;

    ctx.stepPath = stepPath;
    ctx.stepData = [];
    reporter.onStepStart({ scenarioId: ctx.scenarioId, phase, step, stepPath, ...(setup ? { setup } : {}) });

    try {
      resolvedStep = withStepTimeout(this.resolveStep(step, ctx), stepTimeoutMs);
      const handler = this.registry.get(resolvedStep.op);
      const run = handler(ctx, resolvedStep);
      result =
        resolvedStep.timeoutMs !== undefined
          ? await withTimeout(
            run,
            resolvedStep.timeoutMs,
            `Step timeout after ${resolvedStep.timeoutMs}ms: "${resolvedStep.op}"`,
          )
          : await run;

      if (resolvedStep.saveAs) {
        ctx.resources.set(resolvedStep.saveAs, result);
      }
      return result;
    } catch (err: any) {
      stepError = err;
      throw err;
    } finally {
      const durationMs = Date.now() - stepStart;
      // Taken for every mobile step so the figure never carries over; only a slow one is worth reporting.
      const slowestCallMs = ctx.mobile?.takeSlowestCallMs() ?? 0;
      const data = ctx.stepData ?? [];
      ctx.stepData = undefined;
      reporter.onStepEnd({
        scenarioId: ctx.scenarioId,
        phase,
        step: resolvedStep ?? step,
        ok: !stepError,
        error: stepError,
        durationMs,
        stepPath,
        ...(slowestCallMs >= SLOW_CALL_REPORT_MS ? { slowestCallMs } : {}),
        ...(data.length ? { data } : {}),
        ...(setup ? { setup } : {}),
      });
    }
  }
}
