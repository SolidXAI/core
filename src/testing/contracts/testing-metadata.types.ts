export type ScenarioType = "api" | "ui" | "mixed" | "mobile";

export interface TestingDataRecord {
  modelUserKey: string;
  recUserKeyValue: string;
  data: Record<string, any>;
}

export interface TestingRoleSpec {
  name: string;
  permissions?: string[];
}

export interface TestingUserSpec {
  username: string;
  email: string;
  password: string;
  fullName?: string;
  mobile?: string;
  roles?: string[];
  /**
   * Seed this user through the registered IExtensionUserCreationProvider, making it
   * an instance of the app's extension entity rather than a base `User`.
   *
   * Absent means a base `User`, so existing specs are unaffected. Set it on users
   * that carry extension fields (`userType` and the like) - without it those fields
   * are ignored and a plain `User` is created.
   *
   * `roles` is ignored on a flagged user: the provider derives them from the
   * extension fields, exactly as it does on the model's own CRUD form.
   */
  isExtensionUser?: boolean;
  [key: string]: any;
}

export interface TestingMetadata {
  testing: {
    specs?: string[];
    roles?: TestingRoleSpec[];
    users?: TestingUserSpec[];
    data?: TestingDataRecord[];
    scenarios: ScenarioSpec[];
    setups?: SetupSpec[];
  };
}

/**
 * @deprecated Ignored. Every setup is shared; use `restoreFrom: { setup, fresh: true }` for a private copy.
 * Kept so older imports still compile.
 */
export type SetupScope = "run" | "scenario";

/** A named starting state that scenarios restore from. Not a test: never selected, counted or reported as a scenario. */
export interface SetupSpec {
  id: string;
  name: string;
  type: "ui" | "api" | "mixed" | "mobile";
  /**
   * @deprecated Ignored: every setup is shared, and a stored `scope` is never an error. For a private copy of a setup,
   * a scenario uses `restoreFrom: { setup, fresh: true }`.
   */
  scope?: SetupScope;
  /** Parent setup whose state is restored before these steps run. */
  from?: string;
  steps: StepBlock[];
  /** Check-only steps proving a restored state works. Required for ui, mixed and mobile. First step of a ui or mixed setup must be ui.goto. */
  ready?: StepBlock[];
  /** saveAs names from `steps` that consumers can read as ${res:<name>}. */
  exports?: string[];
  /** Steps that undo the setup's server-side effects. */
  teardown?: StepBlock[];
}

/** `restoreFrom` on a scenario: a setup id, or `{ setup, fresh: true }` to run that setup again just for this scenario. */
export type RestoreFromRef = string | { setup: string; fresh?: boolean };

/** sessionStorage per origin, captured at the end of a setup. Playwright's storageState does not include it. */
export type SessionStorageByOrigin = Record<string, Record<string, string>>;

export interface ScenarioSpec {
  id: string;
  name?: string;
  type: ScenarioType;
  params?: Record<string, any>;
  tags?: string[];
  timeoutMs?: number;
  /**
   * How long each step may take, for every step that sets no timeout of its own: the wait for browser and device
   * steps (`with.timeoutMs`), the step-level `timeoutMs` for the rest. `timeoutMs` above bounds the whole scenario.
   */
  stepTimeoutMs?: number;
  retries?: number;
  /**
   * UI and API scenarios: a skip rule only. If a listed scenario is in the same run and does not pass, this one is
   * reported as blocked. It does not add scenarios to the run. Mobile scenarios: legacy behaviour (pulls the dependency
   * into the run and orders it first).
   */
  dependsOn?: string[];
  /**
   * UI and API scenarios: the setup this scenario starts from (see SetupSpec). Mobile scenarios: the id of another
   * scenario whose session is restored (legacy behaviour).
   */
  restoreFrom?: RestoreFromRef;
  /** Keep this scenario's browser storage state (cookies + localStorage) after it passes. */
  saveSession?: boolean;
  /**
   * Browser context for this scenario:
   * - `shared` (default): keep the context left by the previous scenario.
   * - `restore`: new context seeded from the nearest `dependsOn` entry that saved a session.
   * - `fresh`: new empty context.
   */
  session?: ScenarioSessionMode;
  /**
   * Mobile only. Marks the one scenario that brings the app back to its signed-out start screen from any state. A real
   * iPhone cannot clear an app's data, so the runner runs this before a scenario that needs a fresh start. It is never run
   * or counted as a scenario of its own.
   */
  reset?: boolean;
  steps: StepBlock[];
}

export type ScenarioSessionMode = "shared" | "restore" | "fresh";

/**
 * How UI steps react when their primary selector is missing:
 * - `off`: primary selector only.
 * - `report` (default): fall back to `fallbacks` / `fingerprint`, keep running, report the heal.
 * - `auto`: as `report`, and mark the heal for automatic application to the scenario file.
 */
export type HealingPolicy = "off" | "report" | "auto";

/**
 * Identity of a UI target, recorded at authoring time and used to re-find the element
 * when every selector misses. Matched with Playwright's user-facing locators only.
 */
export interface TargetFingerprint {
  role?: string;
  name?: string;
  label?: string;
  placeholder?: string;
  testId?: string;
  text?: string;
  /** Selector scoping the search, e.g. a dialog or form. */
  within?: string;
}

/**
 * Identity of a mobile element, recorded at authoring time and used to find it again when every locator misses. Only
 * `accessibilityId`, `resourceId`, `text` and `label` are matched today; `kind` and `within` are kept for the reviewer.
 */
export interface MobileFingerprint {
  /** Short class of the element, e.g. "Button", "EditText", "XCUIElementTypeButton". */
  kind?: string;
  /** The visible label the author saw. */
  label?: string;
  text?: string;
  /** Content description on Android, name on iOS. */
  accessibilityId?: string;
  /** Android resource id without the package prefix. */
  resourceId?: string;
  /** Nearest ancestor with an accessibility id. */
  within?: { by: string; value: string };
}

/**
 * A step can be written in a phase block (Given/When/Then/And) or as a flat op step.
 */
export type StepBlock =
  | { given: OpStep }
  | { when: OpStep }
  | { then: OpStep | OpStep[] }
  | { and: OpStep }
  | OpStep;

export interface OpStep {
  op: string;
  with?: Record<string, any>;
  saveAs?: string;
  name?: string;
  // spec is used by op "test.spec" to point to a registered custom spec implementation.
  spec?: string;
  timeoutMs?: number;
}
