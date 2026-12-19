import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { valueHasRemoteTrue } from "./gate-no-remote";
import { type AsyncD1Exec, openLocalD1 } from "./local-d1";
import { splitSqlQuery } from "./sql-split";

export type FixtureD1Session = { exec: AsyncD1Exec; dispose: () => Promise<void> };

export async function waitForFixtureBackground(
	base: string,
	request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<void> {
	const response = await request(`${base}/api/__test/background`, { method: "POST" });
	if (!response.ok) throw new Error("fixture background barrier failed");
	await response.arrayBuffer();
}

function assertRunPaths(persist: string, config: string): void {
	const lane = basename(dirname(persist));
	const expectedRunDir = lane === "e2e-pw" ? "e2e-pw-run" : "e2e-run";
	if (
		!isAbsolute(persist) ||
		!isAbsolute(config) ||
		(lane !== "e2e" && lane !== "e2e-pw") ||
		basename(dirname(dirname(persist))) !== ".cloudflare" ||
		config !==
			join(dirname(dirname(persist)), expectedRunDir, basename(persist), "local.config.json")
	)
		throw new Error("fixture D1 requires matching isolated run paths");
}

async function assertIsolatedStore(path: string): Promise<void> {
	const entry = await lstat(path);
	if (entry.isSymbolicLink() || (entry.isFile() && entry.nlink > 1)) {
		throw new Error("fixture D1 storage must be isolated without linked entries");
	}
	if (entry.isDirectory()) {
		for (const name of await readdir(path)) await assertIsolatedStore(join(path, name));
	}
}

async function assertMarker(db: D1Database): Promise<void> {
	try {
		if (
			(
				await db
					.prepare("SELECT value FROM _test_marker WHERE key = 'env'")
					.first<{ value: string }>()
			)?.value === "test"
		)
			return;
	} catch {
		// missing table or marker fails closed below
	}
	throw new Error("refusing fixture SQL without _test_marker env=test");
}

function parseSafeFixtureConfig(raw: string): { databaseId: string } {
	const settings = JSON.parse(raw) as Record<string, unknown>;
	const databases = settings.d1;
	if (
		valueHasRemoteTrue(settings) ||
		settings.vectorize ||
		settings.routes ||
		settings.domains ||
		!Array.isArray(databases) ||
		databases.length !== 1 ||
		(databases[0] as Record<string, unknown>).binding !== "DB" ||
		typeof (databases[0] as Record<string, unknown>).id !== "string"
	) {
		throw new Error("unsafe fixture D1 configuration");
	}
	return { databaseId: String((databases[0] as Record<string, unknown>).id) };
}

export async function openFixtureD1(
	persist: string,
	configPath: string,
	open = openLocalD1,
): Promise<FixtureD1Session> {
	assertRunPaths(persist, configPath);
	const [persistRoot, config, state] = await Promise.all([
		realpath(persist),
		realpath(configPath),
		realpath(join(persist, "v3")),
	]);
	assertRunPaths(persistRoot, config);
	if (state !== join(persistRoot, "v3")) throw new Error("fixture D1 persistence must be isolated");
	const { databaseId } = parseSafeFixtureConfig(await readFile(config, "utf8"));
	await assertIsolatedStore(state);
	const handle = await open(persistRoot, databaseId);
	try {
		await assertMarker(handle.db);
	} catch (err) {
		await handle.dispose();
		throw err;
	}
	let disposed = false;
	return {
		async exec(args) {
			if (disposed) throw new Error("fixture D1 runtime disposed");
			if (
				args[0] !== "--command" ||
				!args[1]?.trim() ||
				args.length > 3 ||
				(args.length === 3 && args[2] !== "--json")
			)
				throw new Error("expected fixture SQL command");
			await assertMarker(handle.db);
			const statements = splitSqlQuery(args[1]);
			return JSON.stringify(await handle.db.batch(statements.map((sql) => handle.db.prepare(sql))));
		},
		async dispose() {
			if (disposed) return;
			disposed = true;
			await handle.dispose();
		},
	};
}

async function findSqliteStore(state: string): Promise<string> {
	const dir = join(state, "d1", "miniflare-D1DatabaseObject");
	const entries = await readdir(dir);
	const file = entries.find((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
	if (!file) throw new Error(`fixture SQLite store missing in ${dir}`);
	return join(dir, file);
}

/** Fast direct-SQLite fixture D1 session reusing the same isolation and marker checks without spawning Miniflare per file. */
export async function openDirectSqliteD1(
	persist: string,
	configPath: string,
): Promise<FixtureD1Session> {
	assertRunPaths(persist, configPath);
	const [persistRoot, config, state] = await Promise.all([
		realpath(persist),
		realpath(configPath),
		realpath(join(persist, "v3")),
	]);
	assertRunPaths(persistRoot, config);
	if (state !== join(persistRoot, "v3")) throw new Error("fixture D1 persistence must be isolated");
	parseSafeFixtureConfig(await readFile(config, "utf8"));
	await assertIsolatedStore(state);
	const sqlitePath = await findSqliteStore(state);
	const db = new DatabaseSync(sqlitePath);
	db.exec("PRAGMA busy_timeout = 5000;");
	const checkMarker = () => {
		try {
			const row = db.prepare("SELECT value FROM _test_marker WHERE key = 'env'").get() as
				{ value?: string } | undefined;
			if (row?.value === "test") return;
		} catch {
			// missing table or marker fails closed below
		}
		throw new Error("refusing fixture SQL without _test_marker env=test");
	};
	try {
		checkMarker();
	} catch (err) {
		db.close();
		throw err;
	}
	let disposed = false;
	return {
		async exec(args) {
			if (disposed) throw new Error("fixture D1 runtime disposed");
			if (
				args[0] !== "--command" ||
				!args[1]?.trim() ||
				args.length > 3 ||
				(args.length === 3 && args[2] !== "--json")
			) {
				throw new Error("expected fixture SQL command");
			}
			checkMarker();
			const sql = args[1].trim();
			if (args[2] === "--json") {
				const results = db.prepare(sql).all();
				return JSON.stringify([{ results, success: true }]);
			}
			db.exec(sql);
			return JSON.stringify([{ results: [], success: true }]);
		},
		async dispose() {
			if (disposed) return;
			disposed = true;
			db.close();
		},
	};
}
