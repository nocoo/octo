import { describe, expect, it, vi } from "bun:test";
import { cfDevArgs, runDev } from "./dev";

describe("dev", () => {
	it("builds cf dev args for the dev port", () => {
		expect(cfDevArgs()).toEqual([
			"dev",
			"--mode",
			"development",
			"--",
			"--host",
			"127.0.0.1",
			"--port",
			"7059",
			"--strictPort",
		]);
	});

	it("runs prepare and spawns cf dev inside apps/web", async () => {
		const commands: Array<{ cmd: string[]; cwd: string }> = [];
		const spawn = (cmd: string[], cwd: string) => {
			commands.push({ cmd, cwd });
			return {
				exited: Promise.resolve(0),
				kill: () => undefined,
			};
		};
		const prepare = vi.fn();
		expect(await runDev("/tmp", spawn, prepare)).toBe(0);
		expect(prepare).toHaveBeenCalledWith("/tmp");
		expect(commands).toEqual([
			{
				cmd: ["/tmp/node_modules/.bin/cf", ...cfDevArgs(7059)],
				cwd: "/tmp/apps/web",
			},
		]);
	});

	it("returns 1 when the exit code is missing", async () => {
		const spawn = () => ({
			exited: Promise.resolve(undefined as unknown as number),
			kill: () => undefined,
		});
		expect(await runDev("/tmp", spawn, () => undefined)).toBe(1);
	});
});
