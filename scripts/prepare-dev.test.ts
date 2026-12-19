import { describe, expect, it, vi } from "bun:test";

const mocks = vi.hoisted(() => ({
	ensureDevVars: vi.fn(),
	ensureLocalSchema: vi.fn(async () => undefined),
	writeLocalRuntimeConfig: vi.fn(),
}));

vi.mock("./ensure-dev-vars", () => ({
	ensureDevVars: mocks.ensureDevVars,
}));
vi.mock("./local-d1", () => ({ ensureLocalSchema: mocks.ensureLocalSchema }));
vi.mock("./local-config", () => ({
	LOCAL_CF_CONFIG: ".cloudflare/local.config.json",
	writeLocalRuntimeConfig: mocks.writeLocalRuntimeConfig,
}));

import { bunDevSpawn, main as devMain, prepareDev, runDev } from "./dev";
import { prepareServer, runDevServer, main as serverMain } from "./dev-server";

describe("prepare helpers", () => {
	it("prepares dev and server workspaces", async () => {
		await prepareDev("/tmp");
		await prepareServer("/tmp");
		expect(mocks.ensureDevVars).toHaveBeenCalled();
		expect(mocks.ensureLocalSchema).toHaveBeenCalled();
		expect(mocks.writeLocalRuntimeConfig).toHaveBeenCalledWith("/tmp");
		const spawn = () => ({
			exited: Promise.resolve(0),
			kill: () => undefined,
		});
		expect(await runDev("/tmp", spawn)).toBe(0);
		expect(await runDevServer("/tmp", spawn)).toBe(0);
		expect(await devMain("/tmp", spawn, () => undefined)).toBe(0);
		expect(await serverMain("/tmp", spawn, () => undefined)).toBe(0);
	});

	it("spawns a short-lived process", async () => {
		const child = bunDevSpawn(["/bin/echo", "ok"], process.cwd());
		expect(await child.exited).toBe(0);
		const missing = bunDevSpawn([], process.cwd());
		missing.kill();
		expect(await missing.exited).toBeGreaterThan(0);
		const sleeper = bunDevSpawn(["/bin/sleep", "30"], process.cwd());
		sleeper.kill();
		expect(await sleeper.exited).toBeGreaterThan(0);
	});
});
