import type { Browser, BrowserContext, CDPSession, Page, ConsoleMessage, Response, Request, Video } from "playwright";

import type { HealEvent } from "../../contracts/runtime-context.types";
import type { HealingPolicy, SessionStorageByOrigin } from "../../contracts/testing-metadata.types";
import type { RunFrameSink } from "../../runner/run-live-frames";
import type { AttachOptions, CaptureOptions, PlaywrightAdapterOptions, ViewportOptions } from "./ui.types";
import { buildTimeline, clipDurationMs, findFfmpeg, joinClips, type ClipTiming, type RunVideoTimeline, type ScenarioMark } from "./run-video";

/** Storage state as returned by `BrowserContext.storageState()`. */
export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

function isAbsoluteUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export const DEFAULT_UI_TIMEOUT_MS = 30_000;
/** Live frames are acked no faster than this, about 25 fps. */
const LIVE_FRAME_MIN_GAP_MS = 40;
/** Keep the buffers bounded so a chatty page can't grow memory without limit. */
const MAX_CONSOLE_ENTRIES = 500;
const MAX_NETWORK_ENTRIES = 500;
const MAX_NETWORK_BODY_CHARS = 16_000;
const STATIC_EXT_RE = /\.(?:css|js|mjs|cjs|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|eot|otf|mp4|webm|mp3|wav|pdf|zip)$/i;
/** {@link PlaywrightAdapter.settle} waits at most this long for the app's requests to finish... */
const SETTLE_TIMEOUT_MS = 5_000;
/** ...and for this long with none in flight, so a request that a finished one starts (the redirect after a login) counts. */
const SETTLE_QUIET_MS = 500;
/** Requests that stay open for as long as the page does: they never finish, so a settle does not wait for them. */
const STREAMING_RESOURCE_TYPES = new Set(["eventsource", "websocket"]);

export interface ConsoleLogEntry {
  type: string;
  text: string;
  location?: string;
}

export interface NetworkLogEntry {
  method: string;
  url: string;
  resourceType?: string;
  requestHeaders?: Record<string, string>;
  requestBody?: string;
  status?: number;
  ok?: boolean;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
  durationMs?: number;
  failure?: string;
}

/** One artifact to hand to the reporter's `attach()` on scenario failure. */
export interface FailureArtifact {
  name: string;
  contentType: string;
  data: Buffer | string;
}

export class PlaywrightAdapter {
  private readonly baseUrl?: string;
  private readonly headless: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly navigationTimeoutMs: number;
  private readonly capture: CaptureOptions;
  private readonly recordVideo: boolean;
  private readonly recordInitialContext: boolean;
  private readonly healing: HealingPolicy;
  private readonly viewport?: ViewportOptions;
  private readonly liveFrames?: RunFrameSink;
  private browser?: Browser;
  private context?: BrowserContext;
  public page?: Page;
  /** The tab {@link openContext} opened: its video is the context's clip, whichever tab is active at close. */
  private contextPage?: Page;
  /** Whether the current context records video: setups and checks open unfilmed contexts so they stay out of the run video. */
  private recording = false;
  /** False when wrapping a caller-owned page via {@link attach}: stop() leaves it open. */
  private ownsBrowser = true;

  /** Per-scenario ring buffers; reset via {@link resetCapture} at each scenario start. */
  private consoleBuf: ConsoleLogEntry[] = [];
  private networkBuf: NetworkLogEntry[] = [];
  private heals: HealEvent[] = [];

  /**
   * Whole-run video: temp dir Playwright writes into, one recording per browser context
   * (a run that switches context for `session: restore|fresh` produces several), and the
   * finalized bytes.
   */
  private videoDir?: string;
  private videoSegments: Array<{ video: Video; startedAt: number; endedAt: number }> = [];
  private segmentStartedAt = 0;
  private scenarioMarks: ScenarioMark[] = [];
  private runVideos: FailureArtifact[] = [];
  private runVideoTimeline?: RunVideoTimeline;
  private readonly requestStartedAt = new Map<Request, number>();
  /** Requests of the current context still in flight, and when one last started or ended (see {@link settle}). */
  private readonly inFlight = new Set<Request>();
  private lastNetworkActivityAt = 0;

  /** The filmed page being streamed to viewers, and the CDP session streaming it (only while someone watches). */
  private livePage?: Page;
  private liveCdp?: CDPSession;
  private liveUnsubscribe?: () => void;
  /** Serializes {@link syncLive} runs so rapid viewer changes cannot create two sessions. */
  private liveSync: Promise<void> = Promise.resolve();

  constructor(opts?: PlaywrightAdapterOptions) {
    this.baseUrl = opts?.baseUrl;
    this.headless = opts?.headless ?? true;
    this.defaultTimeoutMs = opts?.defaultTimeoutMs ?? DEFAULT_UI_TIMEOUT_MS;
    this.navigationTimeoutMs =
      opts?.navigationTimeoutMs ?? this.defaultTimeoutMs;
    this.capture = opts?.capture ?? {};
    this.recordVideo = opts?.recordVideo ?? true;
    this.recordInitialContext = opts?.recordInitialContext ?? true;
    this.healing = opts?.healing ?? "report";
    this.viewport = sanitizeViewport(opts?.viewport);
    this.liveFrames = opts?.liveFrames;
  }

  /**
   * Wrap a page the caller already launched (e.g. a long-lived authoring session), so
   * steps run through the exact handlers the runner uses. The adapter never closes the
   * caller's page, context, or browser.
   */
  static attach(page: Page, opts?: AttachOptions): PlaywrightAdapter {
    const adapter = new PlaywrightAdapter({ ...opts, recordVideo: false });
    adapter.ownsBrowser = false;
    adapter.context = page.context();
    adapter.browser = adapter.context.browser() ?? undefined;
    adapter.page = page;
    adapter.attachCaptureListeners(page);
    adapter.trackRequests(adapter.context);
    return adapter;
  }

  isHeadless(): boolean {
    return this.headless;
  }

  getHealingPolicy(): HealingPolicy {
    return this.healing;
  }

  recordHeal(heal: HealEvent): void {
    this.heals.push(heal);
  }

  /** Heals recorded since the last {@link resetCapture}. */
  getHeals(): HealEvent[] {
    return [...this.heals];
  }

  /**
   * Resolves the timeout for a single Playwright call: an explicit per-step
   * value wins, otherwise the run-wide default applies.
   */
  resolveTimeout(stepTimeoutMs?: number): number {
    return typeof stepTimeoutMs === 'number' && Number.isFinite(stepTimeoutMs)
      ? stepTimeoutMs
      : this.defaultTimeoutMs;
  }

  resolveNavigationTimeout(stepTimeoutMs?: number): number {
    return typeof stepTimeoutMs === 'number' && Number.isFinite(stepTimeoutMs)
      ? stepTimeoutMs
      : this.navigationTimeoutMs;
  }

  async start(): Promise<void> {
    // require, not import(): a CommonJS require honours NODE_PATH, so the runner finds Playwright wherever the caller
    // has it installed (a dynamic import looks only beside the bundle and in its parent folders).
    const { chromium } = require("playwright") as typeof import("playwright");
    this.browser = await chromium.launch({ headless: this.headless });
    // Record a whole-run video only when this run enables it; it is still only KEPT when
    // the run fails (see stop({ keepVideo }) / the runner). The temp dir has to exist
    // before the context is created, since recordVideo is a context-creation option.
    if (this.recordVideo) {
      const os = await import('os');
      const path = await import('path');
      const fs = await import('fs');
      this.videoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solid-run-video-'));
    }
    // Viewers can arrive or leave mid-run; the callback only starts or stops the screencast, never a step.
    this.liveUnsubscribe = this.liveFrames?.onViewersChanged(() => void this.syncLive());
    await this.openContext(undefined, this.recordInitialContext);
  }

  private async openContext(storageState?: StorageState, record = true): Promise<void> {
    if (!this.browser) {
      throw new Error("PlaywrightAdapter: browser is not started");
    }
    this.context = await this.browser.newContext({
      ...contextViewportOptions(this.viewport),
      // At the viewport's own size: without `size` Playwright scales the recording down to fit 800x800, so a 1920x1080
      // run was recorded at about 800x450 and its text was unreadable.
      ...(this.videoDir && record
        ? { recordVideo: { dir: this.videoDir, size: this.viewport ? { width: this.viewport.width, height: this.viewport.height } : { width: 1280, height: 720 } } }
        : {}),
      ...(storageState ? { storageState } : {}),
    });
    this.context.setDefaultTimeout(this.defaultTimeoutMs);
    this.context.setDefaultNavigationTimeout(this.navigationTimeoutMs);
    this.trackRequests(this.context);
    this.recording = !!(this.videoDir && record);
    this.page = await this.context.newPage();
    this.contextPage = this.page;
    this.segmentStartedAt = Date.now();
    this.attachCaptureListeners(this.page);
    // Only filmed (scenario) contexts are streamed; setups, ready-checks and teardown stay out of the live view.
    if (record && this.liveFrames) this.attachLive(this.page);
  }

  private attachLive(page: Page): void {
    this.livePage = page;
    void this.syncLive();
  }

  /**
   * Starts the screencast when someone is watching and stops it when nobody is. Fire-and-forget by design: the step
   * path never awaits it, every CDP call is guarded, and without viewers no CDP session exists at all.
   */
  private syncLive(): Promise<void> {
    this.liveSync = this.liveSync.then(() => this.doSyncLive()).catch(() => {});
    return this.liveSync;
  }

  private async doSyncLive(): Promise<void> {
    const sink = this.liveFrames;
    if (!sink) return;
    try {
      const page = this.livePage;
      const watched = !!page && !page.isClosed() && sink.hasViewers();
      if (!watched) {
        await this.detachLiveCdp();
        return;
      }
      if (this.liveCdp) return;
      const cdp = await page.context().newCDPSession(page);
      this.liveCdp = cdp;
      let lastAckAt = 0;
      cdp.on("Page.screencastFrame", (e: { data: string; sessionId: number }) => {
        try {
          sink.push({ data: e.data, at: Date.now(), url: page.url() });
        } catch {
          // a failing viewer must not stop the stream
        }
        // Chromium sends the next frame only after the ack, so delaying the ack caps the rate.
        const wait = Math.max(0, LIVE_FRAME_MIN_GAP_MS - (Date.now() - lastAckAt));
        setTimeout(() => {
          lastAckAt = Date.now();
          if (this.liveCdp === cdp) void cdp.send("Page.screencastFrameAck", { sessionId: e.sessionId }).catch(() => {});
        }, wait);
      });
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1280, maxHeight: 800 });
    } catch {
      // streaming is best effort
    }
  }

  private async detachLiveCdp(): Promise<void> {
    const cdp = this.liveCdp;
    this.liveCdp = undefined;
    if (!cdp) return;
    try {
      await cdp.send("Page.stopScreencast");
    } catch {
      // the page may already be gone
    }
    try {
      await cdp.detach();
    } catch {
      // ditto
    }
  }

  /**
   * Close the current context and its pages; the browser stays up. Safe to call when no context is open, and
   * {@link stop} still works afterwards. The run video is kept: this records the context's video as a segment
   * (finalized by the close) before closing, exactly as {@link newContext} does, so every context a run opens
   * becomes one clip of the joined run video and nothing is dropped.
   */
  async closeContext(): Promise<void> {
    if (!this.ownsBrowser) return;
    const video = this.recording ? (this.contextPage ?? this.page)?.video() : undefined;
    if (video) this.videoSegments.push({ video, startedAt: this.segmentStartedAt, endedAt: Date.now() });
    // Fire-and-forget through the serialized sync, so a session still being created is detached too.
    this.livePage = undefined;
    void this.syncLive();
    try {
      if (this.context) {
        await this.context.close();
      }
    } finally {
      this.context = undefined;
      this.page = undefined;
      this.contextPage = undefined;
      this.recording = false;
      this.inFlight.clear();
    }
  }

  private trackRequests(context: BrowserContext): void {
    context.on("request", (req: Request) => {
      if (STREAMING_RESOURCE_TYPES.has(req.resourceType())) return;
      this.inFlight.add(req);
      this.lastNetworkActivityAt = Date.now();
    });
    const done = (req: Request) => {
      if (this.inFlight.delete(req)) this.lastNetworkActivityAt = Date.now();
    };
    context.on("requestfinished", done);
    context.on("requestfailed", done);
  }

  /**
   * Waits until the app's requests have finished: none in flight for a short quiet time (counted from this call too,
   * so a request the page starts a moment after the last step is still seen), then the page's DOM is loaded. Bounded
   * by a timeout, never throws. For saving a setup's session: a setup that ends on a click (Sign In) returns while the
   * login request is still in flight, and its session cookie arrives only with the response.
   */
  async settle(opts?: { timeoutMs?: number; quietMs?: number }): Promise<void> {
    const startedAt = Date.now();
    const deadline = startedAt + (opts?.timeoutMs ?? SETTLE_TIMEOUT_MS);
    const quietMs = opts?.quietMs ?? SETTLE_QUIET_MS;
    while (Date.now() < deadline) {
      if (this.inFlight.size === 0 && Date.now() - Math.max(startedAt, this.lastNetworkActivityAt) >= quietMs) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const page = this.page;
    const left = deadline - Date.now();
    if (page && !page.isClosed() && left > 0) {
      await page.waitForLoadState("domcontentloaded", { timeout: left }).catch(() => {});
    }
  }

  /**
   * Replace the current browser context with a new one, optionally seeded with a saved
   * storage state. Used for `session: fresh|restore` scenarios. `record: false` keeps the context out of the run
   * video (default true), for setups and checks that are not part of a scenario.
   */
  async newContext(opts?: { storageState?: StorageState; sessionStorage?: SessionStorageByOrigin; record?: boolean }): Promise<void> {
    if (!this.ownsBrowser) {
      throw new Error("PlaywrightAdapter: cannot replace the context of an attached page");
    }
    await this.closeContext();
    await this.openContext(opts?.storageState, opts?.record ?? true);
    if (opts?.sessionStorage) await this.seedSessionStorage(opts.sessionStorage);
  }

  /**
   * Write saved sessionStorage into the new context's first tab, once. sessionStorage belongs to a tab and an origin,
   * so for each http(s) origin the tab loads an intercepted empty page of that origin (no request reaches the app),
   * sets the items there, and finally returns to about:blank. Nothing re-seeds later: an app that removes keys or
   * clears sessionStorage (logout) and then navigates sees them gone, and a reload keeps what the app changed.
   * Deliberately not an init script: one that re-adds missing keys on every load signs a logged-out user back in on
   * the next navigation. Tabs opened later start empty, as new tabs do in a real browser.
   */
  private async seedSessionStorage(byOrigin: SessionStorageByOrigin): Promise<void> {
    const page = this.page;
    if (!page) return;
    let seeded = false;
    for (const [origin, items] of Object.entries(byOrigin)) {
      if (!isAbsoluteUrl(origin) || !items || Object.keys(items).length === 0) continue;
      let url: string;
      try {
        url = new URL("/__solidx_seed_session_storage__", origin).toString();
      } catch {
        continue;
      }
      await page.route(url, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title></title>" }));
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: this.navigationTimeoutMs });
        // The map is passed as the argument, never spliced into code.
        await page.evaluate((entries: Record<string, string>) => {
          for (const [key, value] of Object.entries(entries)) sessionStorage.setItem(key, value);
        }, items);
        seeded = true;
      } finally {
        await page.unroute(url).catch(() => {});
      }
    }
    if (seeded) await page.goto("about:blank").catch(() => {});
  }

  /** Cookies, localStorage and IndexedDB of the current context, kept in memory by the caller. */
  async storageState(): Promise<StorageState> {
    if (!this.context) {
      throw new Error("PlaywrightAdapter: no browser context");
    }
    return this.context.storageState({ indexedDB: true });
  }

  /** sessionStorage of every open http(s) page, by origin. Pages that cannot be read are ignored. */
  async captureSessionStorage(): Promise<SessionStorageByOrigin> {
    const result: SessionStorageByOrigin = {};
    if (!this.context) return result;
    for (const page of this.context.pages()) {
      try {
        if (page.isClosed() || !/^https?:\/\//i.test(page.url())) continue;
        const snapshot = await page.evaluate(() => ({
          origin: location.origin,
          items: Object.fromEntries(Object.entries(sessionStorage)) as Record<string, string>,
        }));
        result[snapshot.origin] = { ...result[snapshot.origin], ...snapshot.items };
      } catch {
        // closed page or unreadable frame
      }
    }
    return result;
  }

  /** First whole-run video segment, available after {@link stop} has finalized it. */
  getRunVideo(): FailureArtifact | undefined {
    return this.runVideos[0];
  }

  /** Every whole-run video file, after {@link stop}: one, unless clips could not be joined (no ffmpeg). */
  getRunVideos(): FailureArtifact[] {
    return [...this.runVideos];
  }

  /** Where each scenario is in the run video, after {@link stop} kept it. */
  getRunVideoTimeline(): RunVideoTimeline | undefined {
    return this.runVideoTimeline;
  }

  /** Note when a scenario attempt ran, so the run video can show where it is. Only while recording. */
  recordScenario(mark: ScenarioMark): void {
    if (this.videoDir) this.scenarioMarks.push(mark);
  }

  /**
   * Wire console/network listeners once per page. Events accumulate in the per-scenario
   * buffers and are only surfaced (via {@link collectFailureArtifacts}) when a scenario
   * fails — passing scenarios reset and discard them.
   */
  private attachCaptureListeners(page: Page): void {
    if (this.capture.console) {
      page.on("console", (msg: ConsoleMessage) => {
        if (this.consoleBuf.length >= MAX_CONSOLE_ENTRIES) return;
        const loc = msg.location();
        this.consoleBuf.push({
          type: msg.type(),
          text: msg.text(),
          location: loc?.url ? `${loc.url}:${loc.lineNumber ?? 0}` : undefined,
        });
      });
      page.on("pageerror", (err: Error) => {
        if (this.consoleBuf.length >= MAX_CONSOLE_ENTRIES) return;
        this.consoleBuf.push({ type: "pageerror", text: err?.stack || err?.message || String(err) });
      });
    }

    if (this.capture.network) {
      page.on("request", (req: Request) => {
        this.requestStartedAt.set(req, Date.now());
      });
      page.on("response", async (res: Response) => {
        if (this.networkBuf.length >= MAX_NETWORK_ENTRIES) return;
        const req = res.request();
        const captureDetail = shouldCaptureDetailedNetworkEntry(req);
        const requestHeaders = captureDetail ? await req.allHeaders().catch(() => undefined) : undefined;
        const responseHeaders = captureDetail ? await res.allHeaders().catch(() => undefined) : undefined;
        const responseBody = captureDetail ? await this.readResponseBody(res, responseHeaders) : undefined;
        const startedAt = this.requestStartedAt.get(req);
        this.requestStartedAt.delete(req);
        this.networkBuf.push({
          method: req.method(),
          url: res.url(),
          resourceType: req.resourceType(),
          requestHeaders,
          requestBody: captureDetail ? truncateText(req.postData() ?? undefined) : undefined,
          status: res.status(),
          ok: res.ok(),
          responseHeaders,
          responseBody,
          durationMs: startedAt != null ? Date.now() - startedAt : undefined,
        });
      });
      page.on("requestfailed", async (req: Request) => {
        if (this.networkBuf.length >= MAX_NETWORK_ENTRIES) return;
        const startedAt = this.requestStartedAt.get(req);
        this.requestStartedAt.delete(req);
        const captureDetail = shouldCaptureDetailedNetworkEntry(req);
        this.networkBuf.push({
          method: req.method(),
          url: req.url(),
          resourceType: req.resourceType(),
          requestHeaders: captureDetail ? await req.allHeaders().catch(() => undefined) : undefined,
          requestBody: captureDetail ? truncateText(req.postData() ?? undefined) : undefined,
          failure: req.failure()?.errorText ?? "request failed",
          durationMs: startedAt != null ? Date.now() - startedAt : undefined,
        });
      });
    }
  }

  /** Clear the per-scenario buffers. Called by the engine at each scenario start. */
  resetCapture(): void {
    this.consoleBuf = [];
    this.networkBuf = [];
    this.heals = [];
    this.requestStartedAt.clear();
  }

  getConsoleLog(): ConsoleLogEntry[] {
    return this.consoleBuf;
  }

  getNetworkLog(): NetworkLogEntry[] {
    return this.networkBuf;
  }

  private async readResponseBody(res: Response, headers?: Record<string, string>): Promise<string | undefined> {
    const contentType = String(headers?.["content-type"] ?? headers?.["Content-Type"] ?? "").toLowerCase();
    const contentLength = Number(headers?.["content-length"] ?? headers?.["Content-Length"] ?? 0);
    if (contentLength && contentLength > MAX_NETWORK_BODY_CHARS) {
      return `[body omitted: ${contentLength} bytes]`;
    }
    if (!isTextLikeContentType(contentType)) return undefined;
    try {
      return truncateText(await res.text());
    } catch {
      return undefined;
    }
  }

  /**
   * Build the text artifacts to attach when the current scenario has FAILED (console +
   * network logs). Honors this adapter's capture flags. Returns an empty list when no page
   * is open (e.g. an API scenario). Failure screenshots were removed — the whole-run video
   * (kept only on failure) is the visual failure artifact now.
   */
  async collectFailureArtifacts(): Promise<FailureArtifact[]> {
    if (!this.page) return [];
    const artifacts: FailureArtifact[] = [];

    if (this.capture.console && this.consoleBuf.length) {
      artifacts.push({
        name: "console.json",
        contentType: "application/json",
        data: JSON.stringify(this.consoleBuf),
      });
    }

    if (this.capture.network && this.networkBuf.length) {
      artifacts.push({
        name: "network.json",
        contentType: "application/json",
        data: JSON.stringify(this.networkBuf),
      });
    }

    return artifacts;
  }

  async stop(opts?: { keepVideo?: boolean }): Promise<void> {
    if (!this.ownsBrowser) {
      this.context = undefined;
      this.page = undefined;
      this.browser = undefined;
      return;
    }
    const keepVideo = opts?.keepVideo ?? false;
    this.liveUnsubscribe?.();
    this.liveUnsubscribe = undefined;
    // closeContext() grabs the video handle first; its file is only finalized on close().
    await this.closeContext();

    if (this.videoDir) {
      try {
        const fs = await import('fs');
        // Only read the recording into memory when the caller wants to keep it (i.e. the
        // run FAILED). Passing runs discard the webm unread — no wasted IO/memory.
        if (keepVideo && this.videoSegments.length) {
          await this.keepRunVideo(this.videoDir);
        }
        // Clean up the temp recording directory either way.
        await fs.promises.rm(this.videoDir, { recursive: true, force: true }).catch(() => {});
      } catch {
        // A video read failure must never mask the real run result.
      } finally {
        this.videoDir = undefined;
        this.videoSegments = [];
        this.scenarioMarks = [];
      }
    }

    try {
      if (this.browser) {
        await this.browser.close();
      }
    } finally {
      this.browser = undefined;
    }
  }

  /**
   * Read the run's recording into {@link runVideos} as one `run.webm` (clips joined with ffmpeg when the run opened
   * several contexts) and work out where each scenario is in it. Without ffmpeg several clips stay `run-<n>.webm`.
   */
  private async keepRunVideo(dir: string): Promise<void> {
    const fs = await import('fs');
    const path = await import('path');
    const files = await Promise.all(this.videoSegments.map((s) => s.video.path()));
    const ffmpeg = await findFfmpeg();
    const clips: ClipTiming[] = [];
    for (const [i, s] of this.videoSegments.entries()) {
      const measured = ffmpeg ? await clipDurationMs(ffmpeg, files[i]) : undefined;
      clips.push({ startedAt: s.startedAt, endedAt: s.endedAt, durationMs: measured ?? s.endedAt - s.startedAt });
    }

    let joined: string | undefined = files.length === 1 ? files[0] : undefined;
    if (!joined && ffmpeg) {
      const out = path.join(dir, 'run-joined.webm');
      if (await joinClips(ffmpeg, files, path.join(dir, 'clips.txt'), out)) joined = out;
    }
    const names = joined ? ['run.webm'] : files.map((_, i) => `run-${i + 1}.webm`);
    for (const [i, file] of (joined ? [joined] : files).entries()) {
      this.runVideos.push({ name: names[i], contentType: 'video/webm', data: await fs.promises.readFile(file) });
    }
    this.runVideoTimeline = buildTimeline(clips, names, this.scenarioMarks, !!joined);
  }

  /**
   * Multi-tab support. The onboarding flow needs a second site (the BI OTP portal)
   * open at the same time as the in-progress SPA, without destroying it. Opening a
   * new tab keeps the original page alive on the context; switching just re-points
   * `this.page` so every existing ui.* step targets the active tab.
   */
  async openTab(url?: string, timeoutMs?: number): Promise<void> {
    if (!this.context) throw new Error("Cannot open a tab before the browser context is started.");
    const page = await this.context.newPage();
    this.attachCaptureListeners(page);
    this.page = page;
    if (url) {
      await page.goto(this.resolveUrl(url), {
        timeout: this.resolveNavigationTimeout(timeoutMs),
        waitUntil: "domcontentloaded",
      });
    }
  }

  /** Switch the active page to the tab at `index` (0 = first/onboarding tab). */
  switchTab(index: number): void {
    if (!this.context) throw new Error("No browser context; cannot switch tabs.");
    const pages = this.context.pages();
    if (index < 0 || index >= pages.length) {
      throw new Error(`switchTab: index ${index} out of range (open tabs: ${pages.length}).`);
    }
    this.page = pages[index];
  }

  /** Number of currently open tabs. */
  tabCount(): number {
    return this.context ? this.context.pages().length : 0;
  }

  /** Close the active tab and make the first remaining tab active. */
  async closeTab(): Promise<void> {
    if (!this.context || !this.page) return;
    const current = this.page;
    const pages = this.context.pages();
    if (pages.length <= 1) return; // never close the last tab
    await current.close();
    this.page = this.context.pages()[0];
  }

  resolveUrl(url: string): string {
    if (isAbsoluteUrl(url)) return url;
    if (this.baseUrl) {
      // Treat the configured base as a prefix and keep it whole, matching how
      // the API adapter combines axios `baseURL` with a relative url. Resolving
      // through `new URL()` follows RFC 3986 and discards any path on the base,
      // so an application registered at https://host/myapp would send "/login"
      // to https://host/login instead of https://host/myapp/login.
      return `${this.baseUrl.replace(/\/+$/, "")}/${url.replace(/^\/+/, "")}`;
    }
    return url;
  }
}

function truncateText(value?: string): string | undefined {
  if (!value) return undefined;
  if (value.length <= MAX_NETWORK_BODY_CHARS) return value;
  return `${value.slice(0, MAX_NETWORK_BODY_CHARS)}\n… [truncated ${value.length - MAX_NETWORK_BODY_CHARS} chars]`;
}

function isTextLikeContentType(contentType: string): boolean {
  if (!contentType) return true;
  return (
    contentType.includes("json") ||
    contentType.includes("text/") ||
    contentType.includes("javascript") ||
    contentType.includes("xml") ||
    contentType.includes("html") ||
    contentType.includes("x-www-form-urlencoded")
  );
}

function shouldCaptureDetailedNetworkEntry(req: Request): boolean {
  const resourceType = req.resourceType().toLowerCase();
  if (resourceType === "xhr" || resourceType === "fetch") return true;

  const method = req.method().toUpperCase();
  if (method !== "GET" && method !== "HEAD") return true;

  const url = req.url().toLowerCase();
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (STATIC_EXT_RE.test(pathname)) return false;
  } catch {
    if (STATIC_EXT_RE.test(url)) return false;
  }

  return resourceType === "document";
}

/** A usable viewport, or undefined (Playwright's default window) when the size is missing or nonsense. */
export function sanitizeViewport(viewport?: ViewportOptions): ViewportOptions | undefined {
  if (!viewport) return undefined;
  const width = Math.trunc(Number(viewport.width));
  const height = Math.trunc(Number(viewport.height));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 200 || height < 200 || width > 7680 || height > 4320) {
    return undefined;
  }
  const scale = Number(viewport.deviceScaleFactor);
  return {
    width,
    height,
    ...(viewport.isMobile ? { isMobile: true } : {}),
    ...(viewport.hasTouch ? { hasTouch: true } : {}),
    ...(Number.isFinite(scale) && scale > 0 && scale <= 5 ? { deviceScaleFactor: scale } : {}),
    ...(typeof viewport.userAgent === "string" && viewport.userAgent.trim() && viewport.userAgent.length <= 400
      ? { userAgent: viewport.userAgent.trim() }
      : {}),
  };
}

/** The Playwright `newContext` options a viewport stands for. */
export function contextViewportOptions(viewport?: ViewportOptions): Record<string, unknown> {
  if (!viewport) return {};
  return {
    viewport: { width: viewport.width, height: viewport.height },
    ...(viewport.isMobile ? { isMobile: true } : {}),
    ...(viewport.hasTouch ? { hasTouch: true } : {}),
    ...(viewport.deviceScaleFactor ? { deviceScaleFactor: viewport.deviceScaleFactor } : {}),
    ...(viewport.userAgent ? { userAgent: viewport.userAgent } : {}),
  };
}
