import { describe, expect, it, vi } from "bun:test";
import { runDevServer } from "./dev-server";

describe("dev-server", () => {
	it("spawns cf dev after prepare", async () => {
		const prepare = vi.fn();
		const spawn = vi.fn(() => ({ exited: Promise.resolve(0) }));
		expect(await runDevServer("/tmp", spawn, prepare, 37059)).toBe(0);
		expect(prepare).toHaveBeenCalledWith("/tmp");
		expect(spawn).toHaveBeenCalledWith(
			[
				"/tmp/node_modules/.bin/cf",
				"dev",
				"--mode",
				"development",
				"--",
				"--host",
				"127.0.0.1",
				"--port",
				"37059",
				"--strictPort",
			],
			"/tmp/apps/web",
		);
	});
});
