import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { runDev } from "./dev";
import { runDevServer } from "./dev-server";
import { LOCAL_CF_CONFIG, resolveCloudflareWorkerConfig } from "./local-config";

vi.mock("./local-d1", () => ({ ensureLocalSchema: vi.fn(async () => undefined) }));

describe("daily local config startup", () => {
	it.each(["dev", "dev:server"])(
		"%s writes local runtime config without production domains or vectorize",
		async (entrypoint) => {
			const cwd = await mkdtemp(join(tmpdir(), "octo-local-config-"));
			await writeFile(join(cwd, "dev.vars.example"), "API_KEY_PEPPER=local-test\n");
			const commands: Array<{ cmd: string[]; cwd: string }> = [];
			const spawn = (cmd: string[], spawnCwd: string) => {
				commands.push({ cmd, cwd: spawnCwd });
				return { exited: Promise.resolve(0), kill: () => undefined };
			};
			try {
				if (entrypoint === "dev") await runDev(cwd, spawn);
				else await runDevServer(cwd, spawn);
				const local = JSON.parse(await readFile(join(cwd, LOCAL_CF_CONFIG), "utf8")) as Record<
					string,
					unknown
				>;
				expect(local.name).toBe("octo");
				expect(local.vectorize).toBeUndefined();
				expect(local.routes).toBeUndefined();
				expect(local.domains).toBeUndefined();
				expect(local.d1).toEqual([
					{ binding: "DB", name: "octo-db", id: "ea0b54d7-4853-4a5b-9128-405d8aaf97da" },
				]);
				expect(local.r2).toEqual([{ binding: "FILES", name: "octo-files" }]);
				expect(await readFile(join(cwd, ".dev.vars"), "utf8")).toContain("local-test");
				expect(commands[0]?.cwd).toBe(join(cwd, "apps/web"));
				expect(commands[0]?.cmd).toEqual(expect.arrayContaining(["dev", "--mode", "development"]));
				const prod = resolveCloudflareWorkerConfig("production");
				expect(prod.domains).toEqual(["octo.hexly.ai"]);
				expect((prod.env as Record<string, unknown>).VEC).toEqual({
					type: "vectorize",
					name: "octo-vec-te3-small-1536",
					dev: { remote: false },
				});
			} finally {
				await rm(cwd, { recursive: true, force: true });
			}
		},
	);
});
