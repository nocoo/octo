import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { OCTO_D1_DATABASE_ID } from "../apps/web/cloudflare.config";
import { CORE_MIGRATION } from "./schema";
import { splitSqlQuery } from "./sql-split";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export type D1Exec = (args: string[]) => string;
export type AsyncD1Exec = (args: string[]) => Promise<string>;

export type LocalD1Handle = {
	db: D1Database;
	dispose: () => Promise<void>;
};

export async function openLocalD1(
	persistTo: string,
	databaseId = OCTO_D1_DATABASE_ID,
): Promise<LocalD1Handle> {
	const mf = new Miniflare({
		host: "127.0.0.1",
		port: 0,
		cf: false,
		telemetry: { enabled: false },
		resourcePersistencePath: join(persistTo, "v3"),
		workers: [
			{
				config: {
					name: "octo-local-d1",
					compatibilityDate: "2026-04-01",
					manifest: {
						mainModule: "worker.mjs",
						modules: {
							"worker.mjs": {
								type: "esm",
								contents: 'export default { fetch() { return new Response("ok"); } }',
							},
						},
					},
					env: {
						DB: { type: "d1", id: databaseId },
					},
				},
				dev: { unsafeRegisterWorker: false },
			},
		],
	});
	await mf.ready;
	const db = (await mf.getD1Database("DB")) as unknown as D1Database;
	return {
		db,
		dispose: () => mf.dispose(),
	};
}

export function tableExists(d1: D1Exec, name: string): boolean {
	const stdout = d1([
		"--command",
		`SELECT name FROM sqlite_master WHERE type='table' AND name='${name}'`,
		"--json",
	]);
	const start = stdout.indexOf("[");
	if (start < 0) {
		return false;
	}
	const parsed = JSON.parse(stdout.slice(start)) as Array<{ results?: Array<{ name?: string }> }>;
	const rows = parsed[0]?.results ?? [];
	return rows.some((row) => row.name === name);
}

const ADDED_COLUMNS: Record<string, { table: string; names: string[] }> = {
	"0010_vector_convergence.sql": { table: "vector_sync_jobs", names: ["visible_generation"] },
	"0006_tag_positions.sql": { table: "memory_tags", names: ["position"] },
	"0007_vector_sync_retries.sql": {
		table: "vector_sync_jobs",
		names: ["attempts", "last_error", "dead_at", "lease_dirty"],
	},
};

export function applyMigrations(d1: D1Exec, migrationsDir = join(root, "migrations")): void {
	if (!tableExists(d1, "spaces")) {
		d1([`--file=${join(root, CORE_MIGRATION)}`]);
	}
	for (const file of readdirSync(migrationsDir)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		if (file === "0001_core.sql") {
			continue;
		}
		const addedColumns = ADDED_COLUMNS[file];
		if (addedColumns) {
			const output = d1([
				"--command",
				`SELECT name FROM pragma_table_info('${addedColumns.table}')`,
				"--json",
			]);
			const result = JSON.parse(output.slice(output.indexOf("["))) as Array<{
				results?: Array<{ name: string }>;
			}>;
			if (
				addedColumns.names.every((name) =>
					result[0]?.results?.some((column) => column.name === name),
				)
			)
				continue;
		}
		d1([`--file=${join(migrationsDir, file)}`]);
	}
}

export async function applyMigrationsAsync(
	db: D1Database,
	migrationsDir = join(root, "migrations"),
): Promise<void> {
	const spaces = await db
		.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='spaces'")
		.all<{ name?: string }>();
	if (!spaces.results?.some((row) => row.name === "spaces")) {
		const coreStatements = splitSqlQuery(readFileSync(join(root, CORE_MIGRATION), "utf8"));
		if (coreStatements.length > 0) {
			await db.batch(coreStatements.map((sql) => db.prepare(sql)));
		}
	}
	for (const file of readdirSync(migrationsDir)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		if (file === "0001_core.sql") {
			continue;
		}
		const addedColumns = ADDED_COLUMNS[file];
		if (addedColumns) {
			const pragma = await db
				.prepare(`SELECT name FROM pragma_table_info('${addedColumns.table}')`)
				.all<{ name: string }>();
			if (
				addedColumns.names.every((name) => pragma.results?.some((column) => column.name === name))
			) {
				continue;
			}
		}
		const statements = splitSqlQuery(readFileSync(join(migrationsDir, file), "utf8"));
		if (statements.length > 0) {
			await db.batch(statements.map((sql) => db.prepare(sql)));
		}
	}
}

export function writeTestMarker(d1: D1Exec): void {
	d1([
		"--command",
		"CREATE TABLE IF NOT EXISTS _test_marker (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
	]);
	const existing = readTestMarkerValue(d1);
	if (existing === "test") {
		return;
	}
	if (existing !== null) {
		throw new Error("refusing to overwrite _test_marker");
	}
	d1(["--command", "INSERT INTO _test_marker (key, value) VALUES ('env', 'test')"]);
}

export function readTestMarkerValue(d1: D1Exec): string | null {
	return markerValue(
		d1(["--command", "SELECT value FROM _test_marker WHERE key = 'env'", "--json"]),
	);
}

function markerValue(stdout: string): string | null {
	const start = stdout.indexOf("[");
	if (start < 0) {
		return null;
	}
	const parsed = JSON.parse(stdout.slice(start)) as Array<{ results?: Array<{ value?: string }> }>;
	return parsed[0]?.results?.[0]?.value ?? null;
}

export function assertTestMarker(d1: D1Exec): void {
	const value = readTestMarkerValue(d1);
	if (value !== "test") {
		throw new Error("refusing to mutate D1 without _test_marker env=test");
	}
}

export async function assertAsyncTestMarker(d1: AsyncD1Exec): Promise<void> {
	const output = await d1([
		"--command",
		"SELECT value FROM _test_marker WHERE key = 'env'",
		"--json",
	]);
	if (markerValue(output) !== "test") {
		throw new Error("refusing to mutate D1 without _test_marker env=test");
	}
}

export async function ensureLocalSchema(
	persistTo = join(root, ".cloudflare/state"),
	open = openLocalD1,
): Promise<void> {
	const handle = await open(persistTo);
	try {
		await applyMigrationsAsync(handle.db);
	} finally {
		await handle.dispose();
	}
}
