import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runIfMain } from "./cli";
import { bunDevSpawn, cfDevArgs, prepareDev } from "./dev";
import { DEV_WORKER_PORT } from "./ports";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function prepareServer(cwd = root): Promise<void> {
	await prepareDev(cwd);
}

export async function runDevServer(
	cwd = root,
	spawn: (cmd: string[], cwd: string) => { exited: Promise<number> },
	prepare: (cwd: string) => Promise<void> | void = prepareServer,
	port = DEV_WORKER_PORT,
): Promise<number> {
	await prepare(cwd);
	const cfBin = join(cwd, "node_modules/.bin/cf");
	const proc = spawn([cfBin, ...cfDevArgs(port)], join(cwd, "apps/web"));
	return proc.exited;
}

export async function main(
	cwd = root,
	spawn: (cmd: string[], cwd: string) => { exited: Promise<number> } = bunDevSpawn,
	prepare: (cwd: string) => Promise<void> | void = prepareServer,
	port = DEV_WORKER_PORT,
): Promise<number> {
	return runDevServer(cwd, spawn, prepare, port);
}

await runIfMain(import.meta, main);
