// Purpose: a UI setup that ends on a click which signs in through a background request (Sign In → fetch → cookie →
// redirect) saves the signed-in session, not the one from before the response arrived. Real Chromium; skipped (not
// failed) when it is not installed on this machine.

import * as http from "http";
import type { AddressInfo } from "net";

import type { ScenarioSpec, SetupSpec } from "../contracts/testing-metadata.types";
import { isChromiumInstalled } from "../adapters/ui/browser-provisioner";
import { PlaywrightAdapter } from "../adapters/ui/playwright-adapter";
import { RecordingReporter } from "./recording-reporter";
import { runFromMetadata } from "./run-from-metadata";

/** How long the app takes to answer the login, as a slow dev server does. */
const LOGIN_DELAY_MS = 800;

let chromiumAvailable = false;
let server: http.Server;
let baseUrl = "";

beforeAll(async () => {
  chromiumAvailable = await isChromiumInstalled().catch(() => false);
  server = http.createServer((req, res) => {
    const signedIn = /(?:^|;\s*)sid=ok(?:;|$)/.test(req.headers.cookie ?? "");
    if (req.method === "POST" && req.url === "/api/login") {
      setTimeout(() => {
        res.writeHead(200, { "set-cookie": "sid=ok; Path=/; HttpOnly", "content-type": "application/json" });
        res.end("{}");
      }, LOGIN_DELAY_MS);
      return;
    }
    if (req.url === "/api/slow") {
      setTimeout(() => res.end("{}"), 400);
      return;
    }
    if (req.url === "/login") {
      res.setHeader("content-type", "text/html");
      res.end(`<html><body><button id="signin" onclick="fetch('/api/login', { method: 'POST' }).then(() => { location.href = '/'; })">Sign In</button></body></html>`);
      return;
    }
    if (!signedIn) {
      res.writeHead(302, { location: "/login" });
      res.end();
      return;
    }
    res.setHeader("content-type", "text/html");
    res.end("<html><body><button>Logout</button></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("runIndependent: a UI setup's saved session", () => {
  it("holds the sign-in cookie when the setup ends on the click that signs in", async () => {
    if (!chromiumAvailable) {
      console.warn("Chromium is not installed; skipping the Playwright-backed runner test");
      return;
    }
    const setup: SetupSpec = {
      id: "auth-default",
      name: "Sign in",
      type: "ui",
      // As the agent writes it: the last step is the click, with nothing that waits for the login to finish.
      steps: [
        { op: "ui.goto", with: { url: "/login" } },
        { op: "ui.click", with: { selector: "#signin" } },
      ],
      ready: [
        { op: "ui.goto", with: { url: "/" } },
        { op: "ui.expectVisible", with: { selector: "role=button[name=\"Logout\"i]", timeoutMs: 3000 } },
      ],
    };
    const scenario: ScenarioSpec = {
      id: "home",
      type: "ui",
      restoreFrom: "auth-default",
      steps: [
        { op: "ui.goto", with: { url: "/" } },
        { op: "ui.expectVisible", with: { selector: "role=button[name=\"Logout\"i]", timeoutMs: 3000 } },
      ],
    };
    const reporter = new RecordingReporter();
    await runFromMetadata({
      scenarios: [scenario],
      setups: [setup],
      reporter,
      failFast: false,
      defaults: { retries: 0, retriesOverride: true },
      ui: { baseUrl, recordVideo: false, defaultTimeoutMs: 5000 },
    }).catch(() => undefined);

    expect(reporter.blocked).toEqual([]);
    expect(reporter.scenarioEnds).toEqual([{ id: "home", ok: true }]);
  }, 60_000);

  it("settle waits for a request the page starts just after it is called", async () => {
    if (!chromiumAvailable) return;
    const adapter = new PlaywrightAdapter({ baseUrl, recordVideo: false });
    await adapter.start();
    try {
      await adapter.page!.goto(`${baseUrl}/login`);
      // Starts 100 ms from now and takes 400 ms: a settle that only looked at the moment it was called would miss it.
      await adapter.page!.evaluate(() => {
        setTimeout(() => {
          void fetch("/api/slow").then(() => ((window as any).slowDone = true));
        }, 100);
      });
      const started = Date.now();
      await adapter.settle();
      expect(await adapter.page!.evaluate(() => (window as any).slowDone === true)).toBe(true);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await adapter.stop();
    }
  }, 30_000);
});
