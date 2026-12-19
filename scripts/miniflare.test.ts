import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { describe, expect, it, vi } from "bun:test";
import { createE2eLocalConfigJson } from "./e2e";
import { ensureClientAssets } from "./ensure-dev-vars";
import { bundleWorker, miniflareOptions } from "./miniflare";

const config = createE2eLocalConfigJson(17059, "/assets", "/worker.ts");

describe("direct Miniflare runtime", () => {
	it("serves the Worker directly while retaining the actual static-assets binding", async () => {
		const dir = await mkdtemp(join(tmpdir(), "octo-miniflare-"));
		ensureClientAssets(dir);
		const json = createE2eLocalConfigJson(0, join(dir, "dist/client"), "/worker.ts");
		const runtime = new Miniflare(
			miniflareOptions(
				json,
				dir,
				'export default { async fetch(request, env) { const response = await env.ASSETS.fetch(request); return new Response(response.body, { headers: { "X-Test-Worker": "direct" } }); } }',
				{},
			),
		);
		try {
			const response = await fetch(new URL("/dashboard", await runtime.unsafeGetDirectURL("octo")));
			expect(response.status).toBe(200);
			expect(response.headers.get("X-Test-Worker")).toBe("direct");
			expect(await response.text()).toContain("<title>octo</title>");
		} finally {
			await runtime.dispose();
			await rm(dir, { recursive: true, force: true });
		}
	}, 30_000);
	it("maps only local D1, R2, assets and explicit test bindings", () => {
		const options = miniflareOptions(config, "/run", "export default {}", { RESOURCE_ENV: "test" });
		expect(options.host).toBe("127.0.0.1");
		expect(options.port).toBe(0);
		expect(options.cf).toBe(false);
		expect(options.telemetry).toEqual({ enabled: false });
		expect(options.resourcePersistencePath).toBe("/run/v3");
		expect(options.workers).toHaveLength(2);
		const worker = options.workers[0];
		expect(worker?.config.env).toEqual({
			DB: { type: "d1", id: "ea0b54d7-4853-4a5b-9128-405d8aaf97da" },
			FILES: { type: "r2", name: "octo-files" },
			ASSETS: { type: "worker", worker: "octo-l2-assets" },
			RESOURCE_ENV: { type: "text", value: "test" },
		});
		expect(worker?.config.assets).toBeUndefined();
		expect(options.workers[1]?.config.assets).toMatchObject({
			directory: "/assets",
			notFoundHandling: "single-page-application",
		});
		expect(worker?.dev).toEqual({
			unsafeRegisterWorker: false,
			unsafeDirectSockets: [{ host: "127.0.0.1", port: 17059 }],
		});
		expect(worker?.config.manifest?.modules["worker.mjs"]).toEqual({
			type: "esm",
			contents: "export default {}",
		});
	});
	it.each([
		"invalid json {",
		JSON.stringify({
			...JSON.parse(config),
			r2: [
				{ binding: "FILES", name: "octo-files" },
				{ binding: "OTHER", name: "other" },
			],
		}),
		JSON.stringify({ ...JSON.parse(config), routes: [{ pattern: "example.com" }] }),
		JSON.stringify({ ...JSON.parse(config), domains: ["example.com"] }),
		JSON.stringify({ ...JSON.parse(config), vectorize: [{ binding: "VEC" }] }),
		config.replace('"binding": "DB"', '"binding": "OTHER"'),
		JSON.stringify({ ...JSON.parse(config), unsafe: { ["remote"]: true } }),
	])("rejects unsafe runtime configuration", (json) => {
		expect(() => miniflareOptions(json, "/run", "", {})).toThrow();
	});
	it("bundles the actual fixture entrypoint without writing shared files", async () => {
		const build = vi.spyOn(Bun, "build").mockResolvedValue({
			success: true,
			outputs: [{ text: async () => "worker code" }],
			logs: [],
		} as unknown as Awaited<ReturnType<typeof Bun.build>>);
		try {
			expect(await bundleWorker("/worker.ts")).toBe("worker code");
			expect(build).toHaveBeenCalledWith({
				entrypoints: ["/worker.ts"],
				target: "browser",
				format: "esm",
			});
			build.mockResolvedValueOnce({
				success: false,
				outputs: [],
				logs: [new Error("compile failed")],
			} as unknown as Awaited<ReturnType<typeof Bun.build>>);
			await expect(bundleWorker("/worker.ts")).rejects.toThrow("Worker bundle failed");
			build.mockResolvedValueOnce({
				success: true,
				outputs: [],
				logs: [],
			} as unknown as Awaited<ReturnType<typeof Bun.build>>);
			await expect(bundleWorker("/worker.ts")).rejects.toThrow("Worker bundle failed");
		} finally {
			build.mockRestore();
		}
	});
});
