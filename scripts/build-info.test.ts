import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { generateBuildInfo, main } from "./build-info";
import { resolveCloudflareWorkerConfig } from "./local-config";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.clearAllMocks();
});

describe("Worker build identity", () => {
	it.each(["production", "deploy", "build"])(
		"records the checked-out SHA and UTC time for %s",
		async (command) => {
			const root = await mkdtemp(join(tmpdir(), "octo-build-info-"));
			try {
				const sha = "abc1234";
				vi.mocked(execFileSync).mockReturnValue(`${sha}\n`);
				vi.useFakeTimers();
				vi.setSystemTime(new Date("2026-10-18T01:02:03.456Z"));
				expect(await generateBuildInfo(root, command)).toBe(0);
				expect(execFileSync).toHaveBeenCalledWith("git", ["rev-parse", "--short", "HEAD"], {
					cwd: root,
					encoding: "utf8",
				});
				expect(await readFile(join(root, ".cloudflare/build-info.ts"), "utf8")).toBe(
					`export const BUILD_INFO = ${JSON.stringify({ git_sha: sha, build_time: "2026-10-18T01:02:03.456Z" })};\n`,
				);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	);

	it.each([undefined, "development", "test"])(
		"uses unknown without git for %s",
		async (command) => {
			const root = await mkdtemp(join(tmpdir(), "octo-build-info-"));
			try {
				expect(await generateBuildInfo(root, command)).toBe(0);
				expect(execFileSync).not.toHaveBeenCalled();
				expect(await readFile(join(root, ".cloudflare/build-info.ts"), "utf8")).toBe(
					'export const BUILD_INFO = {"git_sha":"unknown","build_time":"unknown"};\n',
				);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
	);

	it("fails a production build without a git checkout", async () => {
		const root = await mkdtemp(join(tmpdir(), "octo-build-info-"));
		try {
			vi.mocked(execFileSync).mockImplementation(() => {
				throw new Error("not a git checkout");
			});
			await expect(generateBuildInfo(root, "production")).rejects.toThrow();
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("wires cf build and Build Output v1 into the production CI packaging path", async () => {
		const worker = resolveCloudflareWorkerConfig("production");
		expect(worker.entrypoint).toBe("src/server/index.ts");
		const viteConfig = await readFile("apps/web/vite.config.ts", "utf8");
		expect(viteConfig).toContain(".cloudflare/build-info.ts");
		expect(viteConfig).toContain('enforce: "pre"');
		const workflow = await readFile(".github/workflows/quality-slots.yml", "utf8");
		expect(workflow).toContain("b1-build:");
		expect(workflow).toContain("bun run build");
		expect(workflow).toContain("p1-package:");
		expect(workflow).toContain("bun run deploy:check");
		const webPkg = await readFile("apps/web/package.json", "utf8");
		expect(webPkg).toContain("cf deploy --prebuilt --dry-run");
	});

	it("runs the CLI with development defaults", async () => {
		vi.stubEnv("CF_BUILD_MODE", "development");
		expect(await main()).toBe(0);
	});
});
