import { StepRegistry } from "../../core/step-registry";
import { registerNavigationSteps } from "./navigation.step";

function setup(idle: () => Promise<void> = async () => undefined) {
  const page = { goto: jest.fn(async () => undefined), waitForLoadState: jest.fn(idle) };
  const ctx = {
    ui: { page, resolveUrl: (u: string) => `http://app${u}`, resolveNavigationTimeout: (t?: number) => t ?? 30000 },
  } as any;
  const registry = new StepRegistry();
  registerNavigationSteps(registry);
  const run = (w: any) => registry.get("ui.goto")(ctx, { op: "ui.goto", with: w } as any);
  return { page, run };
}

describe("ui.goto", () => {
  it("waits for network idle after load, capped at 5s", async () => {
    const { page, run } = setup();
    await run({ url: "/x" });
    expect(page.goto).toHaveBeenCalledWith("http://app/x", { timeout: 30000 });
    expect(page.waitForLoadState).toHaveBeenCalledWith("networkidle", { timeout: 5000 });
  });

  it("caps the idle wait at a short navigation timeout", async () => {
    const { page, run } = setup();
    await run({ url: "/x", timeoutMs: 1000 });
    expect(page.waitForLoadState).toHaveBeenCalledWith("networkidle", { timeout: 1000 });
  });

  it("does not fail the step when the network never idles", async () => {
    const { run } = setup(async () => {
      throw new Error("Timeout 5000ms exceeded");
    });
    await expect(run({ url: "/x" })).resolves.toBeUndefined();
  });

  it("honours waitUntil and skips the extra idle wait", async () => {
    const { page, run } = setup();
    await run({ url: "/x", waitUntil: "domcontentloaded" });
    expect(page.goto).toHaveBeenCalledWith("http://app/x", { timeout: 30000, waitUntil: "domcontentloaded" });
    expect(page.waitForLoadState).not.toHaveBeenCalled();
  });

  it("rejects an unknown waitUntil", async () => {
    const { page, run } = setup();
    await expect(run({ url: "/x", waitUntil: "soon" })).rejects.toThrow(/waitUntil/);
    expect(page.goto).not.toHaveBeenCalled();
  });
});
