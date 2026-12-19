import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "bun:test";
import {
	bddPaths,
	main,
	PREBUILT_ASSETS_DIR,
	type RunBddOptions,
	runCommand,
	runE2eBdd,
} from "./run-e2e-bdd";

const directories: string[] = [];
afterEach(async () => {
	await Promise.all(
		directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
	);
	vi.restoreAllMocks();
});

function child(): ChildProcess {
	const process = new EventEmitter() as ChildProcess;
	Object.defineProperty(process, "pid", { value: 0, configurable: true });
	Object.defineProperty(process, "exitCode", { value: null, writable: true });
	process.stdout = new EventEmitter() as ChildProcess["stdout"];
	process.stderr = new EventEmitter() as ChildProcess["stderr"];
	process.kill = vi.fn(() => {
		Object.defineProperty(process, "exitCode", { value: 0 });
		process.emit("exit", 0);
		return true;
	});
	return process;
}

async function options(): Promise<RunBddOptions> {
	const root = await mkdtemp(join(tmpdir(), "octo-l3-runner-"));
	directories.push(root);
	const prebuilt = join(root, PREBUILT_ASSETS_DIR);
	await mkdir(prebuilt, { recursive: true });
	await writeFile(join(prebuilt, "index.html"), "<!doctype html><title>octo</title>");
	return {
		root,
		runId: "unit-run",
		command: vi.fn(async () => undefined),
		assertFree: vi.fn(async () => undefined),
		prepareDb: vi.fn(async () => undefined),
		generateJwks: vi.fn(async () => ({ kid: "test", privateJwk: {}, publicJwk: {} })),
		startJwks: vi.fn(async () => ({
			url: "http://127.0.0.1:49152/cdn-cgi/access/certs",
			close: vi.fn(async () => undefined),
		})),
		bundle: vi.fn(async () => "export default {}"),
		createRuntime: vi.fn(() => ({
			ready: Promise.resolve(new URL("http://127.0.0.1:27059")),
			dispose: vi.fn(async () => undefined),
		})),
		wait: vi.fn(async () => undefined),
	};
}

describe("L3 runner", () => {
	it("requires an isolated, unambiguous run ID", () => {
		expect(bddPaths("safe-123", "/repo")).toEqual({
			persist: "/repo/.cloudflare/e2e-pw/safe-123",
			run: "/repo/.cloudflare/e2e-pw-run/safe-123",
			artifacts: "/repo/test-results/l3/safe-123",
		});
		for (const id of ["", "..", "../dev", "a/b", "a\\b", "/tmp", "with space"]) {
			expect(() => bddPaths(id, "/repo")).toThrow("run ID");
		}
	});

	it("builds real assets, checks local config, marks D1, and starts local Miniflare", async () => {
		const deps = await options();
		const order: string[] = [];
		const dispose = vi.fn(async () => undefined);
		deps.prepareDb = vi.fn(async () => {
			order.push("marker+migrations");
		});
		deps.createRuntime = vi.fn((cfg) => {
			order.push("worker");
			expect(cfg.workers[0]?.dev?.unsafeDirectSockets).toEqual([
				{ host: "127.0.0.1", port: 27059 },
			]);
			return {
				ready: Promise.resolve(new URL("http://127.0.0.1:27059")),
				dispose,
			};
		});
		deps.wait = vi.fn(async (base) => {
			expect(base).toBe("http://127.0.0.1:27059");
			order.push("ready");
		});
		expect(await runE2eBdd(deps)).toBe(0);
		expect(order).toEqual(["marker+migrations", "worker", "ready"]);
		const paths = bddPaths("unit-run", deps.root);
		const config = JSON.parse(
			await readFile(join(paths.run, "local.config.json"), "utf8"),
		) as Record<string, unknown>;
		expect(config.main).toBe(join(deps.root ?? "", "tests/fixtures/profile-worker.ts"));
		expect(config.assets).toMatchObject({ directory: join(paths.run, "client") });
		expect(config.vectorize).toBeUndefined();
		expect(config.domains).toBeUndefined();
		expect(await readFile(join(paths.run, ".env"), "utf8")).toContain("RESOURCE_ENV=test");
		expect(await readFile(join(paths.run, ".env"), "utf8")).toContain(
			"ACCESS_JWKS_URL=http://127.0.0.1:49152/cdn-cgi/access/certs",
		);
		expect(deps.assertFree).toHaveBeenCalledWith(27059);
		expect(deps.command).toHaveBeenNthCalledWith(
			1,
			"cf",
			["build"],
			{},
			join(deps.root ?? "", "apps/web"),
		);
		expect(deps.command).toHaveBeenNthCalledWith(
			2,
			"playwright",
			["test", "--config", "playwright.config.ts"],
			expect.objectContaining({
				OCTO_E2E: "http://127.0.0.1:27059",
				OCTO_PERSIST: paths.persist,
				OCTO_L3_ARTIFACTS: paths.artifacts,
				OCTO_JWKS_PORT: "49152",
			}),
			deps.root,
		);
		expect(dispose).toHaveBeenCalledOnce();
		const stub = (await vi.mocked(deps.startJwks as NonNullable<RunBddOptions["startJwks"]>).mock
			.results[0]?.value) as { close: ReturnType<typeof vi.fn> } | undefined;
		expect(stub?.close).toHaveBeenCalledOnce();
		expect(JSON.parse(await readFile(join(paths.artifacts, "run.json"), "utf8"))).toMatchObject({
			base: "http://127.0.0.1:27059",
			persist: paths.persist,
		});
	});

	it("cleans its Worker and JWKS when readiness or Chromium fails", async () => {
		for (const phase of ["wait", "test", "construct"] as const) {
			const deps = await options();
			const dispose = vi.fn(async () => undefined);
			const close = vi.fn(async () => undefined);
			deps.startJwks = async () => ({ url: "http://127.0.0.1:49152/cdn-cgi/access/certs", close });
			deps.createRuntime = () => {
				if (phase === "construct") throw new Error("construct failed");
				return { ready: Promise.resolve(new URL("http://127.0.0.1:27059")), dispose };
			};
			deps.wait = async () => {
				if (phase === "wait") throw new Error("wait failed");
			};
			deps.command = async (bin) => {
				if (bin === "playwright" && phase === "test") throw new Error("test failed");
			};
			await expect(runE2eBdd(deps)).rejects.toThrow(`${phase} failed`);
			expect(close).toHaveBeenCalledOnce();
			expect(dispose).toHaveBeenCalledTimes(phase === "construct" ? 0 : 1);
		}
	});

	it("rejects a reused run or an occupied port before starting", async () => {
		const reused = await options();
		await runE2eBdd(reused);
		await expect(runE2eBdd(reused)).rejects.toThrow("already exists");
		const busy = await options();
		busy.assertFree = async () => {
			throw new Error("occupied");
		};
		await expect(runE2eBdd(busy)).rejects.toThrow("occupied");
		expect(busy.createRuntime).not.toHaveBeenCalled();
	});

	it("runs binaries without a shell and propagates exit, signal, and startup failures", async () => {
		for (const outcome of [0, 2, null, "error"] as const) {
			const spawn = vi.fn(() => {
				const process = child();
				queueMicrotask(() =>
					outcome === "error"
						? process.emit("error", new Error("spawn failed"))
						: process.emit("exit", outcome),
				);
				return process;
			});
			const result = runCommand(
				"playwright",
				["test"],
				{ OCTO_E2E: "local" },
				"/repo",
				spawn as never,
			);
			if (outcome === 0) await expect(result).resolves.toBeUndefined();
			else
				await expect(result).rejects.toThrow(
					outcome === "error" ? "spawn failed" : `playwright exited ${outcome}`,
				);
			expect(spawn).toHaveBeenCalledWith(
				"/repo/node_modules/.bin/playwright",
				["test"],
				expect.objectContaining({
					cwd: "/repo",
					stdio: "inherit",
					env: expect.objectContaining({ OCTO_E2E: "local" }),
				}),
			);
		}
	});

	it("main delegates with no alternate endpoint or process options", async () => {
		const run = vi.fn(async () => 0);
		expect(await main(run)).toBe(0);
		expect(run).toHaveBeenCalledWith();
	});

	it("does not launch Chromium after interruption", async () => {
		const deps = await options();
		deps.wait = async () => {
			process.emit("SIGINT");
		};
		await expect(runE2eBdd(deps)).rejects.toThrow("interrupted");
		expect(deps.command).toHaveBeenCalledTimes(1);
	});

	it("refuses a JWKS stub that does not report an allocated local HTTP port", async () => {
		for (const url of [
			"http://127.0.0.1:0/cdn-cgi/access/certs",
			"https://127.0.0.1:49152",
			"http://example.com:49152",
			"http://127.0.0.1",
		]) {
			const deps = await options();
			const close = vi.fn(async () => undefined);
			deps.startJwks = async () => ({ url, close });
			await expect(runE2eBdd(deps)).rejects.toThrow("allocated local JWKS port");
			expect(close).toHaveBeenCalledOnce();
			expect(deps.createRuntime).not.toHaveBeenCalled();
		}
	});

	it("reuses prebuilt Build Output v1 assets when OCTO_SKIP_BUILD is set", async () => {
		const deps = await options();
		vi.stubEnv("OCTO_SKIP_BUILD", "1");
		try {
			expect(await runE2eBdd(deps)).toBe(0);
			expect(deps.command).toHaveBeenCalledTimes(1);
			expect(deps.command).toHaveBeenCalledWith(
				"playwright",
				["test", "--config", "playwright.config.ts"],
				expect.any(Object),
				deps.root,
			);
			const paths = bddPaths("unit-run", deps.root);
			expect(await readFile(join(paths.run, "client/index.html"), "utf8")).toContain("octo");
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
