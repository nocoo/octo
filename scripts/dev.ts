import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runIfMain } from "./cli";
import { ensureDevVars } from "./ensure-dev-vars";
import { writeLocalRuntimeConfig } from "./local-config";
import { ensureLocalSchema } from "./local-d1";
import { DEV_VITE_PORT } from "./ports";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export type Spawned = { exited: Promise<number>; kill: () => void };

export type DevSpawn = (cmd: string[], cwd: string) => Spawned;

export function cfDevArgs(port = DEV_VITE_PORT): string[] {
	return [
		"dev",
		"--mode",
		"development",
		"--",
		"--host",
		"127.0.0.1",
		"--port",
		String(port),
		"--strictPort",
	];
}

export async function prepareDev(cwd = root): Promise<void> {
	ensureDevVars(cwd);
	await ensureLocalSchema(join(cwd, ".cloudflare/state"));
	writeLocalRuntimeConfig(cwd);
}

export async function runDev(
	cwd = root,
	spawn: DevSpawn,
	prepare: (cwd: string) => Promise<void> | void = prepareDev,
	port = DEV_VITE_PORT,
): Promise<number> {
	await prepare(cwd);
	const cfBin = join(cwd, "node_modules/.bin/cf");
	const proc = spawn([cfBin, ...cfDevArgs(port)], join(cwd, "apps/web"));
	const code = await proc.exited;
	return code ?? 1;
}

export function bunDevSpawn(cmd: string[], cwd: string): Spawned {
	const [bin, ...args] = cmd;
	const proc = spawn(bin ?? "false", args, {
		cwd,
		stdio: "inherit",
		env: process.env,
	});
	return {
		exited: new Promise((resolve) => {
			proc.on("close", (code) => resolve(code ?? 1));
		}),
		kill: () => {
			proc.kill();
		},
	};
}

export async function main(
	cwd = root,
	spawn: DevSpawn = bunDevSpawn,
	prepare: (cwd: string) => Promise<void> | void = prepareDev,
): Promise<number> {
	return runDev(cwd, spawn, prepare);
}

await runIfMain(import.meta, main);
