import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { runIfMain } from "./cli";
import {
	assertLocalConfigJson,
	assertPortFree,
	createE2eLocalConfigJson,
	createExclusiveDir,
	e2eEnvContents,
	prepareE2eDb,
	root,
	waitLive,
} from "./e2e";
import { generateJwksPair, startJwksStub } from "./jwks-stub";
import { bundleWorker, miniflareOptions } from "./miniflare";
import { L3_WORKER_PORT } from "./ports";

export const PREBUILT_ASSETS_DIR = "apps/web/.cloudflare/output/v1/workers/default/assets";

export function bddPaths(runId: string, base = root) {
	if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error("invalid L3 run ID");
	return {
		persist: join(base, ".cloudflare/e2e-pw", runId),
		run: join(base, ".cloudflare/e2e-pw-run", runId),
		artifacts: join(base, "test-results/l3", runId),
	};
}

export function runCommand(
	bin: string,
	args: string[],
	env: Record<string, string>,
	cwd: string,
	spawnFn = spawn,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawnFn(join(cwd, "node_modules/.bin", bin), args, {
			cwd,
			env: { ...process.env, ...env },
			stdio: "inherit",
		});
		child.once("error", reject);
		child.once("exit", (code) => {
			if (code === 0) resolve();
			else reject(new Error(`${bin} exited ${code}`));
		});
	});
}

export type RunBddOptions = {
	root?: string;
	runId?: string;
	command?: typeof runCommand;
	assertFree?: typeof assertPortFree;
	prepareDb?: typeof prepareE2eDb;
	generateJwks?: typeof generateJwksPair;
	startJwks?: typeof startJwksStub;
	bundle?: typeof bundleWorker;
	createRuntime?: (options: MiniflareOptions) => Pick<Miniflare, "ready" | "dispose">;
	wait?: typeof waitLive;
};

export async function runE2eBdd(options: RunBddOptions = {}): Promise<number> {
	const cwd = options.root ?? root;
	const paths = bddPaths(options.runId ?? randomUUID(), cwd);
	await createExclusiveDir(paths.run);
	const configPath = join(paths.run, "local.config.json");
	const assets = join(paths.run, "client");
	const localConfigJson = createE2eLocalConfigJson(
		L3_WORKER_PORT,
		assets,
		join(cwd, "tests/fixtures/profile-worker.ts"),
	);
	assertLocalConfigJson(localConfigJson);
	await writeFile(configPath, localConfigJson);
	const envFile = join(paths.run, ".env");
	const command = options.command ?? runCommand;
	if (process.env.OCTO_SKIP_BUILD !== "1") {
		await command("cf", ["build"], {}, join(cwd, "apps/web"));
	}
	await cp(join(cwd, PREBUILT_ASSETS_DIR), assets, { recursive: true });
	await (options.prepareDb ?? prepareE2eDb)(paths.persist, configPath);
	const assertFree = options.assertFree ?? assertPortFree;
	await assertFree(L3_WORKER_PORT);
	const state = await (options.generateJwks ?? generateJwksPair)();
	const statePath = join(paths.run, "jwks-state.json");
	await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
	const jwks = await (options.startJwks ?? startJwksStub)(0, state);
	let runtime: Pick<Miniflare, "ready" | "dispose"> | undefined;
	let interrupted = false;
	const stop = async (): Promise<void> => {
		await runtime?.dispose();
	};
	const onSignal = (): void => {
		interrupted = true;
		void stop();
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	try {
		const jwksUrl = new URL(jwks.url);
		const jwksPort = Number(jwksUrl.port);
		if (jwksUrl.protocol !== "http:" || jwksUrl.hostname !== "127.0.0.1" || jwksPort <= 0) {
			throw new Error("expected an allocated local JWKS port");
		}
		const envContents = e2eEnvContents(jwksPort, L3_WORKER_PORT);
		await writeFile(envFile, envContents);
		const script = await (options.bundle ?? bundleWorker)(
			join(cwd, "tests/fixtures/profile-worker.ts"),
		);
		if (interrupted) throw new Error("L3 interrupted");
		const mfConfig = miniflareOptions(
			localConfigJson,
			paths.persist,
			script,
			parseEnv(envContents),
		);
		runtime = (options.createRuntime ?? ((cfg) => new Miniflare(cfg)))(mfConfig);
		await runtime.ready;
		const base = `http://127.0.0.1:${L3_WORKER_PORT}`;
		await (options.wait ?? waitLive)(base, 60_000);
		if (interrupted) throw new Error("L3 interrupted");
		await mkdir(paths.artifacts, { recursive: true });
		await writeFile(join(paths.artifacts, "run.json"), JSON.stringify({ base, ...paths }, null, 2));
		console.log(`L3 artifacts: ${paths.artifacts}`);
		await command(
			"playwright",
			["test", "--config", "playwright.config.ts"],
			{
				OCTO_E2E: base,
				OCTO_PERSIST: paths.persist,
				OCTO_CONFIG: configPath,
				OCTO_JWKS_STATE: statePath,
				OCTO_JWKS_PORT: String(jwksPort),
				OCTO_L3_ARTIFACTS: paths.artifacts,
			},
			cwd,
		);
		return 0;
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		try {
			await stop();
		} finally {
			await jwks.close();
		}
	}
}

export async function main(run = runE2eBdd): Promise<number> {
	return run();
}

await runIfMain(import.meta, main);
