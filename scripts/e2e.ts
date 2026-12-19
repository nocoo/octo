import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { authorProfileOutboundFetch } from "../tests/fixtures/author-profile-outbound-data";
import { ensureClientAssets } from "./ensure-dev-vars";
import { valueHasRemoteTrue } from "./gate-no-remote";
import {
	generateJwksPair,
	type JwksState,
	type JwksStub,
	L2_ACCESS_AUD,
	l2AccessIss,
	l2JwksUrl,
	startJwksStub,
} from "./jwks-stub";
import { buildLocalWorkerConfig } from "./local-config";
import { applyMigrations, assertTestMarker, openLocalD1, writeTestMarker } from "./local-d1";
import { bundleWorker, miniflareOptions } from "./miniflare";
import { L2_JWKS_PORT, L2_WORKER_PORT } from "./ports";
import { splitSqlQuery } from "./sql-split";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function persistDir(runId: string, base = root): string {
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(runId)) throw new Error("invalid L2 run id");
	return join(base, ".cloudflare/e2e", runId);
}

export function assertLocalConfigJson(configJson: string): void {
	const parsed = JSON.parse(configJson) as unknown;
	if (valueHasRemoteTrue(parsed)) {
		throw new Error("cloudflare config enables remote bindings");
	}
}

export function createE2eLocalConfigJson(
	port: number,
	assetsDir: string,
	mainPath: string,
): string {
	const config = buildLocalWorkerConfig({
		mode: "test",
		port,
		assetsDir,
		mainPath,
	});
	return `${JSON.stringify(config, null, 2)}\n`;
}

export function occupyingPid(port: number): string {
	try {
		return execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
			encoding: "utf8",
		})
			.trim()
			.split("\n")
			.filter(Boolean)
			.join(",");
	} catch {
		return "unknown";
	}
}

export function listenErrorCode(err: unknown): string {
	return err && typeof err === "object" && "code" in err
		? String((err as { code: unknown }).code)
		: "";
}

export function listenError(err: unknown, port: number): unknown {
	if (listenErrorCode(err) === "EADDRINUSE") {
		return new Error(`port ${port} already in use (pid ${occupyingPid(port)})`);
	}
	return err;
}

export async function assertPortFree(port: number): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const server = createServer();
		server.once("error", (err) => {
			reject(listenError(err, port));
		});
		server.listen(port, "127.0.0.1", () => {
			server.close(() => resolve());
		});
	});
}

export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitLive(base: string, timeoutMs: number, sleeper = sleep): Promise<void> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		try {
			const res = await fetch(`${base}/api/live`);
			if (res.ok) {
				const body = (await res.json()) as { d1_marker?: string };
				if (body.d1_marker === "test") {
					return;
				}
			}
		} catch {
			// retry
		}
		await sleeper(200);
	}
	throw new Error("live poll timeout");
}

export function e2eApiTargets(shard?: ShardSpec, base = root): string[] {
	const files = readdirSync(join(base, "tests/api"))
		.filter(
			(name) =>
				name.endsWith(".test.ts") &&
				name !== "author-profile-runtime.test.ts" &&
				name !== "search-ranking.test.ts",
		)
		.sort((a, b) => a.localeCompare(b))
		.map((name) => `tests/api/${name}`);
	return [...files, ...(shard ? [`--shard=${shard.raw}`] : [])];
}

export function spawnTestProcess(
	env: Record<string, string>,
	spawnFn: typeof spawn = spawn,
	targets: string[] = e2eApiTargets(),
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawnFn("bun", ["test", "--timeout", "120000", ...targets], {
			cwd: root,
			env: { ...process.env, ...env },
			stdio: "inherit",
			detached: true,
		});
		const onSignal = (): void => {
			void stopChild(child);
		};
		process.on("SIGINT", onSignal);
		process.on("SIGTERM", onSignal);
		child.on("exit", (code) => {
			process.off("SIGINT", onSignal);
			process.off("SIGTERM", onSignal);
			if (code === 0) {
				resolve();
			} else {
				reject(new Error(`bun test exited ${code}`));
			}
		});
	});
}

export async function createExclusiveDir(path: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	try {
		await mkdir(path);
	} catch (err) {
		const code =
			err && typeof err === "object" && "code" in err
				? String((err as { code: unknown }).code)
				: "";
		if (code === "EEXIST") {
			throw new Error(`persist dir already exists: ${path}`, { cause: err });
		}
		throw err;
	}
}

export async function prepareE2eDbDirect(
	persistTo: string,
	configPath: string,
	migrationsDir = join(root, "migrations"),
	open = openLocalD1,
): Promise<void> {
	const parsed = JSON.parse(readFileSync(configPath, "utf8")) as {
		d1?: Array<{ binding?: string; id?: string }>;
	};
	const databaseId = parsed.d1?.[0]?.id;
	const handle = await open(persistTo, databaseId);
	try {
		const db = handle.db;
		await db.batch([
			db.prepare(
				"CREATE TABLE IF NOT EXISTS _test_marker (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
			),
			db.prepare("INSERT INTO _test_marker (key, value) VALUES ('env', 'test')"),
		]);
		const marker = await db
			.prepare("SELECT value FROM _test_marker WHERE key = 'env'")
			.first<{ value: string }>();
		if (marker?.value !== "test") {
			throw new Error("refusing to mutate D1 without _test_marker env=test");
		}
		const statements: string[] = [];
		for (const file of readdirSync(migrationsDir)
			.filter((name) => name.endsWith(".sql"))
			.sort()) {
			statements.push(...splitSqlQuery(readFileSync(join(migrationsDir, file), "utf8")));
		}
		if (statements.length > 0) {
			await db.batch(statements.map((sql) => db.prepare(sql)));
		}
	} finally {
		await handle.dispose();
	}
}

export async function prepareE2eDb(
	persistTo: string,
	config: string,
	execFactory?: () => (args: string[]) => string,
): Promise<void> {
	await createExclusiveDir(persistTo);
	if (execFactory) {
		const d1 = execFactory();
		writeTestMarker(d1);
		assertTestMarker(d1);
		applyMigrations(d1);
		return;
	}
	await prepareE2eDbDirect(persistTo, config);
}

export function stopProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
	if (pid === undefined || pid <= 0) {
		return;
	}
	try {
		process.kill(-pid, signal);
	} catch {
		try {
			process.kill(pid, signal);
		} catch {
			// already gone
		}
	}
}

const stoppingChildren = new WeakMap<ChildProcess, Promise<void>>();

function childExited(child: ChildProcess): boolean {
	return child.exitCode != null || child.signalCode != null;
}

export async function stopChild(child: ChildProcess, sleeper = sleep): Promise<void> {
	const inflight = stoppingChildren.get(child);
	if (inflight) {
		return inflight;
	}
	const work = (async () => {
		if (childExited(child)) {
			return;
		}
		const exited = new Promise<void>((resolve) => {
			child.once("exit", () => resolve());
		});
		stopProcessGroup(child.pid, "SIGTERM");
		child.kill("SIGTERM");
		await Promise.race([exited, sleeper(1_000)]);
		if (!childExited(child)) {
			stopProcessGroup(child.pid, "SIGKILL");
			child.kill("SIGKILL");
			await exited;
		}
	})();
	stoppingChildren.set(child, work);
	try {
		await work;
	} finally {
		stoppingChildren.delete(child);
	}
}

export function e2eEnvContents(jwksPort = L2_JWKS_PORT, workerPort = L2_WORKER_PORT): string {
	const iss = l2AccessIss(jwksPort);
	return [
		"API_KEY_PEPPER=change-me-api-key-pepper",
		"ATTACHMENT_URL_SECRET=change-me-attachment-url-secret",
		`ATTACHMENT_URL_HOST=http://127.0.0.1:${workerPort}`,
		`OCTO_SETTINGS_KEY=${Buffer.alloc(32, 0x42).toString("base64")}`,
		"RESOURCE_ENV=test",
		`CF_ACCESS_TEAM_DOMAIN=${iss}`,
		`CF_ACCESS_AUD=${L2_ACCESS_AUD}`,
		`ACCESS_JWKS_URL=${l2JwksUrl(jwksPort)}`,
		"OCTO_VECTOR_SYNC_CONCURRENCY=1",
		"",
	].join("\n");
}

export function authorProfileRuntimeEnvContents(
	jwksPort = L2_JWKS_PORT,
	workerPort = L2_WORKER_PORT,
): string {
	return `${e2eEnvContents(jwksPort, workerPort).trimEnd()}\nAUTHOR_PROFILE_REAL_FETCH=1\n`;
}

export const AUTHOR_PROFILE_L2_PORT = 17_058;

export function attachAuthorProfileOutbound(config: MiniflareOptions): void {
	const dev = config.workers?.[0]?.dev;
	if (!dev) return;
	dev.outboundService = {
		type: "fetcher",
		handler: (request, miniflare) => {
			const url = new URL(request.url);
			if (url.origin === "https://lizheng.blog" && url.pathname === "/api/authors/profile") {
				return authorProfileOutboundFetch(request as unknown as Request);
			}
			return miniflare.dispatchFetch(request);
		},
	} as NonNullable<typeof dev.outboundService>;
}

export async function runAuthorProfileRuntimeL2(options: {
	state: JwksState;
	jwksPort: number;
	jwksStatePath: string;
	script?: string;
	bundle?: typeof bundleWorker;
	assertFree?: (port: number) => Promise<void>;
	wait?: (base: string, timeoutMs: number) => Promise<void>;
}): Promise<void> {
	const port = AUTHOR_PROFILE_L2_PORT;
	const runId = `author-profile-${Date.now()}`;
	const persistTo = persistDir(runId);
	const tmp = join(root, ".cloudflare/e2e-run", runId);
	await mkdir(join(tmp, "dist/client"), { recursive: true });
	ensureClientAssets(join(tmp));
	const configPath = join(tmp, "local.config.json");
	const configJson = createE2eLocalConfigJson(
		port,
		join(tmp, "dist/client"),
		join(root, "tests/fixtures/worker.ts"),
	);
	await writeFile(configPath, configJson);
	const envContents = authorProfileRuntimeEnvContents(options.jwksPort, port);
	await writeFile(join(tmp, ".env"), envContents);
	const [, , script] = await Promise.all([
		prepareE2eDb(persistTo, configPath),
		(options.assertFree ?? assertPortFree)(port),
		options.script !== undefined
			? Promise.resolve(options.script)
			: (options.bundle ?? bundleWorker)(join(root, "tests/fixtures/worker.ts")),
	]);
	const profileConfig = miniflareOptions(configJson, persistTo, script, parseEnv(envContents));
	attachAuthorProfileOutbound(profileConfig);
	const runtime = new Miniflare(profileConfig);
	try {
		await runtime.ready;
		const base = `http://127.0.0.1:${port}`;
		await (options.wait ?? waitLive)(base, 60_000);
		await spawnTestProcess(
			{
				OCTO_E2E: base,
				OCTO_JWKS_STATE: options.jwksStatePath,
				OCTO_JWKS_PORT: String(options.jwksPort),
				OCTO_E2E_PROFILE: "1",
			},
			spawn,
			["tests/api/author-profile-runtime.test.ts"],
		);
	} finally {
		await runtime.dispose();
	}
}

export type ShardSpec = {
	raw: string;
	index: number;
	total: number;
};

export function parseShardFlag(argv: readonly string[]): ShardSpec | undefined {
	let raw: string | undefined;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (!arg) continue;
		if (arg === "--shard") {
			raw = argv[i + 1];
			if (!raw) throw new Error("missing value for --shard");
			i += 1;
		} else if (arg.startsWith("--shard=")) {
			raw = arg.slice("--shard=".length);
		}
	}
	if (raw === undefined) return undefined;
	const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw);
	if (!match) {
		throw new Error(`invalid --shard value: ${raw}`);
	}
	const index = Number(match[1]);
	const total = Number(match[2]);
	if (index > total) {
		throw new Error(`invalid --shard range: ${raw}`);
	}
	return { raw, index, total };
}

export type RunE2eOptions = {
	runId?: string;
	port?: number;
	jwksPort?: number;
	shard?: ShardSpec;
	spawnTest?: (
		env: Record<string, string>,
		spawnFn?: typeof spawn,
		targets?: string[],
	) => Promise<void>;
	createRuntime?: (options: MiniflareOptions) => Pick<Miniflare, "ready" | "dispose">;
	bundle?: typeof bundleWorker;
	prepareDb?: (persistTo: string, config: string) => Promise<void>;
	wait?: (base: string, timeoutMs: number) => Promise<void>;
	assertFree?: (port: number) => Promise<void>;
	generateJwks?: () => Promise<JwksState>;
	startJwks?: (port: number, state: JwksState) => Promise<JwksStub>;
	authorProfileRuntime?: typeof runAuthorProfileRuntimeL2;
};

export async function runE2eApi(options: RunE2eOptions = {}): Promise<number> {
	const runId = options.runId ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
	const port = options.port ?? L2_WORKER_PORT;
	const persistTo = persistDir(runId);
	const tmp = join(root, ".cloudflare/e2e-run", runId);
	await mkdir(join(tmp, "dist/client"), { recursive: true });
	ensureClientAssets(join(tmp));
	const configPath = join(tmp, "local.config.json");
	const configJson = createE2eLocalConfigJson(
		port,
		join(tmp, "dist/client"),
		join(root, "tests/fixtures/worker.ts"),
	);
	assertLocalConfigJson(configJson);
	await writeFile(configPath, configJson);
	const envFile = join(tmp, ".env");
	const jwksPort = options.jwksPort ?? L2_JWKS_PORT;
	await writeFile(envFile, e2eEnvContents(jwksPort, port));
	const assertFree = options.assertFree ?? assertPortFree;
	const [state] = await Promise.all([
		(options.generateJwks ?? generateJwksPair)(),
		(options.prepareDb ?? prepareE2eDb)(persistTo, configPath),
		assertFree(port),
		assertFree(jwksPort),
	]);
	const jwksStatePath = join(tmp, "jwks-state.json");
	await writeFile(jwksStatePath, JSON.stringify(state));
	const jwks = await (options.startJwks ?? startJwksStub)(jwksPort, state);
	const base = `http://127.0.0.1:${port}`;
	let runtime: Pick<Miniflare, "ready" | "dispose"> | undefined;
	let stopping: Promise<void> | undefined;
	let interrupted = false;
	const cleanup = (): Promise<void> => {
		stopping ??= (async () => {
			try {
				await runtime?.dispose();
			} finally {
				await jwks.close();
			}
		})();
		return stopping;
	};
	const onSignal = (): void => {
		interrupted = true;
		void cleanup().catch(() => {
			process.exitCode = 1;
		});
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	try {
		const script = await (options.bundle ?? bundleWorker)(join(root, "tests/fixtures/worker.ts"));
		if (interrupted) throw new Error("L2 interrupted");
		const config = miniflareOptions(
			configJson,
			persistTo,
			script,
			parseEnv(e2eEnvContents(jwksPort, port)),
		);
		runtime = (options.createRuntime ?? ((config) => new Miniflare(config)))(config);
		await runtime.ready;
		await (options.wait ?? waitLive)(base, 60_000);
		if (interrupted) throw new Error("L2 interrupted");
		const env = {
			OCTO_E2E: base,
			OCTO_PERSIST: persistTo,
			OCTO_CONFIG: configPath,
			OCTO_JWKS_STATE: jwksStatePath,
			OCTO_JWKS_PORT: String(jwksPort),
			OCTO_E2E_DIRECT_D1: "1",
		};
		const runTest = options.spawnTest ?? spawnTestProcess;
		if (!options.shard || options.shard.index === 1) {
			await runTest(env, spawn, ["tests/api/search-ranking.test.ts"]);
		}
		await runTest(env, spawn, e2eApiTargets(options.shard));
		const runProfile = !options.shard || options.shard.index === options.shard.total;
		if (runProfile) {
			await (options.authorProfileRuntime ?? runAuthorProfileRuntimeL2)({
				state,
				jwksPort,
				jwksStatePath,
				script,
				...(options.bundle ? { bundle: options.bundle } : {}),
				...(options.assertFree ? { assertFree: options.assertFree } : {}),
				...(options.wait ? { wait: options.wait } : {}),
			});
		}
		if (interrupted) throw new Error("L2 interrupted");
		return 0;
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		await cleanup();
	}
}
