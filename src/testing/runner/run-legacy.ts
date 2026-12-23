import type { Reporter } from "../reporter/reporter.types";
import type { TestingMetadata, TestingDataRecord, ScenarioSpec, SetupSpec } from "../contracts/testing-metadata.types";
import type { ApiAdapterOptions } from "../adapters/api/api.types";
import type { PlaywrightAdapterOptions } from "../adapters/ui/ui.types";
import { ApiAdapter } from "../adapters/api/api-adapter";
import { createDefaultStepRegistry } from "../runtime/default-registry";
import { SimpleResourceStore } from "../core/resource-store";
import { RandomDataRegistry } from "../core/random-data";
import { SpecRegistry } from "../core/spec-registry";
import { TestingEngine } from "../core/testing-engine";
import { filterScenarios } from "./scenario-filter";
import { buildTestDataIndex, createCloseOnCancel, finishMedia, resolveSecretsByScenario, splitResetScenario, type RunnerOptions } from "./run-shared";
import { ensureUiStarted, scenarioNeedsMobile, scenarioNeedsUi } from "./lifecycle";
import { ensureChromiumInstalled } from "../adapters/ui/browser-provisioner";
import { RunCanceledError } from "./run-cancellation";
import { ConsoleReporter } from "../reporter/console-reporter";
import type { PlaywrightAdapter as UiAdapter, StorageState } from "../adapters/ui/playwright-adapter";
import {
  expandWithDependencies,
  orderByDependencies,
  expandRestoreFrom,
  sessionSourceFor,
  splitUnrunnable,
  usesDependencies,
  validateSessions,
  type UnrunnableScenario,
} from "./scenario-graph";

/**
 * Give a scenario the browser context its `session` asks for. `justStarted` skips a
 * redundant context swap when the browser was opened for this very scenario.
 */

/**
 * The scenarios set aside as unrunnable that this run reports: the ones it selected, plus the broken ones they wait on
 * (so a skip names a failure the run shows). Broken ones first, so each skip follows the failure that caused it.
 */
function selectedUnrunnable(unrunnable: UnrunnableScenario[], selected: Array<{ id: string }>): UnrunnableScenario[] {
  const byId = new Map(unrunnable.map((u) => [u.scenario.id, u]));
  const keep = new Set<string>();
  for (const { id } of selected) {
    for (let at = byId.get(id); at && !keep.has(at.scenario.id); at = at.blockedBy ? byId.get(at.blockedBy) : undefined) {
      keep.add(at.scenario.id);
    }
  }
  const kept = unrunnable.filter((u) => keep.has(u.scenario.id));
  return [...kept.filter((u) => u.error), ...kept.filter((u) => !u.error)];
}

async function prepareSession(
  ui: UiAdapter,
  scenario: ScenarioSpec,
  byId: Map<string, ScenarioSpec>,
  saved: Map<string, StorageState>,
  justStarted: boolean,
): Promise<void> {
  if (scenario.session === "fresh") {
    if (!justStarted) await ui.newContext();
    return;
  }
  if (scenario.session === "restore") {
    const source = sessionSourceFor(scenario, byId);
    const storageState = source ? saved.get(source) : undefined;
    if (!storageState) {
      // The source passed (or this scenario would have been skipped) but never opened a page.
      throw new Error(`Scenario "${scenario.id}" restores the session of "${source}", which saved no browser state`);
    }
    await ui.newContext({ storageState });
  }
}

export async function runLegacy(opts: RunnerOptions): Promise<void> {
  const startedAt = Date.now();
  const registry = createDefaultStepRegistry();

  const engine = new TestingEngine(registry, opts.defaults, (error) => !opts.signal?.aborted && !(error instanceof RunCanceledError));
  // The reset scenario is setup, not a scenario: it is never selected, run on its own, or counted.
  const { reset: resetScenario, rest: unexpandedScenarios } = splitResetScenario(
    opts.scenarios ?? opts.metadata?.testing?.scenarios ?? [],
  );
  // A scenario whose restoreFrom or dependsOn names a scenario that is not there cannot run, nor can what needs it. They
  // are reported as failed / skipped below instead of stopping the run before the others start.
  const { runnable, unrunnable } = splitUnrunnable(unexpandedScenarios, resetScenario?.id);
  // restoreFrom becomes dependsOn + session: restore + saveSession on its source, so the rest of the run sees only those.
  const allScenarios = expandRestoreFrom(runnable, resetScenario?.id);
  const filterOptions = {
    scenarioIds: opts.scenarioIds,
    includeTags: opts.includeTags,
    skipScenarioIds: opts.skipScenarioIds,
  };
  const selected = expandWithDependencies(allScenarios, filterScenarios(allScenarios, filterOptions));
  const notRunnable = selectedUnrunnable(unrunnable, filterScenarios(unrunnable.map((u) => u.scenario), filterOptions));
  // Without dependsOn/session settings a run keeps its original contract: file order,
  // one shared browser context, stop at the first failure.
  const dependencyMode = usesDependencies(selected);
  const scenarios = dependencyMode ? orderByDependencies(selected) : selected;
  if (dependencyMode) validateSessions(scenarios);
  const scenarioById = new Map(scenarios.map((s) => [s.id, s]));

  const specRegistry = new SpecRegistry();
  const testData = buildTestDataIndex(opts.data ?? opts.metadata?.testing?.data);
  if (opts.specs) {
    opts.specs(specRegistry);
  }

  // Fetch the browser before the reporter starts drawing its footer, so the download
  // gets a clean terminal and a missing browser fails before any scenario runs.
  if (scenarios.some(scenarioNeedsUi)) {
    await ensureChromiumInstalled();
  }

  const resources = new SimpleResourceStore();
  const reporter: Reporter = opts.reporter ?? new ConsoleReporter();
  const api = new ApiAdapter(opts.api);
  const { PlaywrightAdapter } = await import("../adapters/ui/playwright-adapter");
  const ui = new PlaywrightAdapter(opts.ui);
  const randomData = new RandomDataRegistry();
  const ctxBase = { resources, randomData, reporter, api, ui, specRegistry, testData, env: opts.env, options: opts.options };
  const uiStarted = { value: false };
  const mobileStarted = { value: false }; // never set: the legacy runner does not run mobile scenarios
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let runError: unknown;
  const outcomes = new Map<string, "passed" | "failed" | "skipped">();
  const savedSessions = new Map<string, StorageState>();
  // When the run is canceled, close what it opened right away rather than waiting for the step in flight, so a
  // headed browser window goes away. The `finally` below skips closing them a second time.
  const cancel = createCloseOnCancel({ ui, uiStarted, mobileStarted });
  opts.signal?.addEventListener("abort", cancel.close, { once: true });
  const throwIfCanceled = () => {
    if (opts.signal?.aborted) throw new RunCanceledError();
  };

  const reported = [...notRunnable.map((u) => u.scenario), ...scenarios];
  reporter.onRunStart?.({
    total: reported.length,
    startedAt: new Date(startedAt).toISOString(),
    scenarioIds: reported.map((s) => s.id),
    scenarios: reported.map((s) => ({ id: s.id, name: s.name, type: s.type })),
  });

  try {
    // Scenarios that cannot run fail (a broken reference) or are skipped (they need one that cannot run), and the run goes on.
    for (const { scenario, error, blockedBy } of notRunnable) {
      if (error) {
        const failure = new Error(error);
        reporter.onScenarioStart(scenario);
        reporter.onScenarioEnd(scenario, { ok: false, error: failure, durationMs: 0 });
        failed += 1;
        runError = failure;
        outcomes.set(scenario.id, "failed");
      } else {
        skipped += 1;
        outcomes.set(scenario.id, "skipped");
        reporter.onScenarioSkipped?.(scenario, { reason: "dependency_failed", dependency: String(blockedBy) });
      }
    }
    // Checked inside the try so it still reports run.end. Mobile scenarios run only on the independent runner.
    for (const scenario of scenarios) {
      if (scenarioNeedsMobile(scenario)) {
        throw new Error(
          `Scenario "${scenario.id}" is a mobile scenario, which the legacy runner (SOLIDX_TEST_RUNNER=legacy) does not run. Unset SOLIDX_TEST_RUNNER to run it.`,
        );
      }
    }

    // One query for the whole run, after onRunStart so a failure here still reports
    // run.end. Keys that do not resolve are not fatal — they surface at the step that
    // references them, where the reporter can name the token and locate the failure.
    const secretsByScenario = await resolveSecretsByScenario(
      resetScenario ? [...scenarios, resetScenario] : scenarios,
      opts.resolveSecrets,
    );

    for (const scenario of scenarios) {
      throwIfCanceled();
      if (dependencyMode) {
        const blocked = (scenario.dependsOn ?? []).find((dep) => outcomes.get(String(dep)) !== "passed");
        if (blocked !== undefined) {
          skipped += 1;
          outcomes.set(scenario.id, "skipped");
          reporter.onScenarioSkipped?.(scenario, { reason: "dependency_failed", dependency: String(blocked) });
          continue;
        }
      }
      if (scenarioNeedsUi(scenario)) {
        const wasStarted = uiStarted.value;
        await ensureUiStarted(ctxBase, uiStarted);
        if (dependencyMode) {
          try {
            await prepareSession(ui, scenario, scenarioById, savedSessions, !wasStarted);
          } catch (error) {
            reporter.onScenarioStart(scenario);
            reporter.onScenarioEnd(scenario, { ok: false, error, durationMs: 0 });
            failed += 1;
            runError = error;
            outcomes.set(scenario.id, "failed");
            if (opts.failFast !== false) throw error;
            continue;
          }
        }
      }
      try {
        await engine.runScenario(scenario, {
          ...ctxBase,
          secrets: secretsByScenario.get(scenario.id),
        });
        passed += 1;
        outcomes.set(scenario.id, "passed");
        if (scenario.saveSession && uiStarted.value) {
          savedSessions.set(scenario.id, await ui.storageState());
        }
      } catch (error) {
        failed += 1;
        outcomes.set(scenario.id, "failed");
        // failFast (the default) stops the run here, with or without dependencies. Otherwise keep going: the
        // first failure is rethrown once every scenario has run, and a dependsOn run skips the failed one's dependents.
        runError ??= error;
        throwIfCanceled();
        if (opts.failFast !== false) throw error;
      }
    }
    if (runError) throw runError;
  } catch (error) {
    // Also catches a setup failure before the loop (unreachable database, absent
    // encryption key), which would otherwise leave runError unset and report ok: true.
    runError = error;
    throw error;
  } finally {
    reporter.onRunEnd?.({
      ok: !runError,
      total: reported.length,
      passed,
      failed,
      ...(dependencyMode || skipped > 0 ? { skipped } : {}),
      durationMs: Date.now() - startedAt,
    });
    opts.signal?.removeEventListener("abort", cancel.close);
    await finishMedia({
      opts,
      reporter,
      ui,
      scenarios,
      outcomes,
      runError,
      uiStarted,
      mobileStarted,
      uiClosedOnCancel: cancel.uiClosed,
      mobileClosedOnCancel: cancel.mobileClosed,
    });
  }
}
