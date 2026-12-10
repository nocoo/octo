import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDirectSqliteD1, openFixtureD1, waitForFixtureBackground } from "./fixture-d1";
import type { LocalD1Handle } from "./local-d1";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const safeConfig = JSON.stringify({
	name: "octo-fixture",
	compatibilityDate: "2026-04-01",
	d1: [{ binding: "DB", name: "octo-db", id: "11111111-1111-1111-1111-111111111111" }],
});

async function layout(config = safeConfig) {
	const base = await realpath(await mkdtemp(join(tmpdir(), "octo-fixture-proxy-")));
	dirs.push(base);
	const persist = join(base, ".cloudflare/e2e/run");
	const configPath = join(base, ".cloudflare/e2e-run/run/local.config.json");
	await mkdir(join(persist, "v3"), { recursive: true });
	await mkdir(join(base, ".cloudflare/e2e-run/run"), { recursive: true });
	await writeFile(configPath, config);
	return { base, persist, configPath };
}

function binding() {
	const first = vi.fn(async (): Promise<unknown> => ({ value: "test" }));
	const prepare = vi.fn((sql: string) => ({ sql, first }));
	const batch = vi.fn(async (_statements: unknown[]) => [{ results: [{ n: 1 }], success: true }]);
	const dispose = vi.fn(async () => {});
	const open = vi.fn(
		async (): Promise<LocalD1Handle> => ({
			db: { prepare, batch } as unknown as D1Database,
			dispose,
		}),
	);
	return { first, prepare, batch, dispose, open };
}

describe("local fixture D1 runtime", () => {
	it("awaits the worker background barrier before using shared local storage", async () => {
		const request = vi.fn(async () => Response.json({ drained: true }));
		await waitForFixtureBackground("http://127.0.0.1:17059", request);
		expect(request).toHaveBeenCalledExactlyOnceWith(
			"http://127.0.0.1:17059/api/__test/background",
			{ method: "POST" },
		);
		await expect(
			waitForFixtureBackground(
				"http://127.0.0.1:17059",
				async () => new Response("missing", { status: 404 }),
			),
		).rejects.toThrow("background barrier failed");
	});

	it("shares v3 persistence with explicit local-only options and splits SQL safely", async () => {
		const f = await layout();
		const b = binding();
		const session = await openFixtureD1(f.persist, f.configPath, b.open);
		expect(b.open).toHaveBeenCalledExactlyOnceWith(
			f.persist,
			"11111111-1111-1111-1111-111111111111",
		);
		const sql =
			"INSERT INTO t VALUES ('quoted ; text'); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; SELECT 2; END; SELECT 3;";
		expect(JSON.parse(await session.exec(["--command", sql, "--json"]))).toEqual([
			{ results: [{ n: 1 }], success: true },
		]);
		expect(b.batch.mock.calls[0]?.[0]).toEqual([
			expect.objectContaining({ sql: "INSERT INTO t VALUES ('quoted ; text')" }),
			expect.objectContaining({
				sql: "CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; SELECT 2; END",
			}),
			expect.objectContaining({ sql: "SELECT 3" }),
		]);
		expect(b.first).toHaveBeenCalledTimes(2);
		await session.dispose();
		await session.dispose();
		expect(b.dispose).toHaveBeenCalledTimes(1);
		await expect(session.exec(["--command", "SELECT 1"])).rejects.toThrow("disposed");
	});

	it.each([null, { value: "production" }, {}])(
		"disposes immediately for a foreign or missing marker %j",
		async (marker) => {
			const f = await layout();
			const b = binding();
			b.first.mockResolvedValue(marker);
			await expect(openFixtureD1(f.persist, f.configPath, b.open)).rejects.toThrow("env=test");
			expect(b.batch).not.toHaveBeenCalled();
			expect(b.dispose).toHaveBeenCalledTimes(1);
		},
	);

	it("disposes on marker read errors and never retries runtime startup failures", async () => {
		const f = await layout();
		const b = binding();
		b.first.mockRejectedValue(new Error("missing table"));
		await expect(openFixtureD1(f.persist, f.configPath, b.open)).rejects.toThrow("env=test");
		expect(b.dispose).toHaveBeenCalledTimes(1);
		b.open.mockRejectedValueOnce(new Error("runtime failed"));
		await expect(openFixtureD1(f.persist, f.configPath, b.open)).rejects.toThrow("runtime failed");
		expect(b.open).toHaveBeenCalledTimes(2);
	});

	it("checks ownership before every SQL operation and propagates execution failures without retry", async () => {
		const f = await layout();
		const b = binding();
		const session = await openFixtureD1(f.persist, f.configPath, b.open);
		try {
			b.first.mockResolvedValueOnce({ value: "production" });
			await expect(session.exec(["--command", "DELETE FROM t"])).rejects.toThrow("env=test");
			expect(b.batch).not.toHaveBeenCalled();
			b.batch.mockRejectedValueOnce(new Error("SQL failed"));
			await expect(session.exec(["--command", "DELETE FROM t"])).rejects.toThrow("SQL failed");
			expect(b.batch).toHaveBeenCalledTimes(1);
		} finally {
			await session.dispose();
		}
	});

	it.each(
		[
			[],
			["--json"],
			["--command"],
			["--command", ""],
			["--command", "SELECT 1", "extra"],
			["--command", "SELECT 1", "--json", "extra"],
		].map((args) => ({ args })),
	)("rejects unsupported fixture arguments $args", async ({ args }) => {
		const f = await layout();
		const b = binding();
		const session = await openFixtureD1(f.persist, f.configPath, b.open);
		try {
			await expect(session.exec(args)).rejects.toThrow("fixture SQL");
			expect(b.batch).not.toHaveBeenCalled();
		} finally {
			await session.dispose();
		}
	});

	it("surfaces disposal failure rather than silently leaking a runtime", async () => {
		const f = await layout();
		const b = binding();
		const session = await openFixtureD1(f.persist, f.configPath, b.open);
		b.dispose.mockRejectedValueOnce(new Error("dispose failed"));
		await expect(session.dispose()).rejects.toThrow("dispose failed");
	});

	it.each(["relative", "daily", "other-run", "other-config"])(
		"rejects unsafe %s paths before booting",
		async (kind) => {
			const f = await layout();
			const b = binding();
			const persist =
				kind === "relative"
					? "state"
					: kind === "daily"
						? join(f.base, ".cloudflare/state")
						: f.persist;
			const configPath =
				kind === "other-run"
					? f.configPath.replace("e2e-run/run/", "e2e-run/other/")
					: kind === "other-config"
						? join(f.base, "cloudflare.config.ts")
						: f.configPath;
			await expect(openFixtureD1(persist, configPath, b.open)).rejects.toThrow("isolated");
			expect(b.open).not.toHaveBeenCalled();
		},
	);

	it.each(["config", "v3"])("rejects %s symlink escapes before booting", async (kind) => {
		const f = await layout();
		const b = binding();
		if (kind === "v3") {
			await rm(join(f.persist, "v3"), { recursive: true });
			await symlink(f.base, join(f.persist, "v3"));
		} else {
			await rm(f.configPath);
			await writeFile(join(f.base, "other.json"), safeConfig);
			await symlink(join(f.base, "other.json"), f.configPath);
		}
		await expect(openFixtureD1(f.persist, f.configPath, b.open)).rejects.toThrow("isolated");
		expect(b.open).not.toHaveBeenCalled();
	});

	it.each([
		{ path: "d1", hardlink: false },
		{ path: "d1/miniflare-D1DatabaseObject", hardlink: false },
		{ path: "d1/miniflare-D1DatabaseObject/store.sqlite", hardlink: false },
		{ path: "d1/miniflare-D1DatabaseObject/store.sqlite", hardlink: true },
	])(
		"rejects nested storage alias $path (hardlink=$hardlink) before booting",
		async ({ path, hardlink }) => {
			const a = await layout();
			const b = await layout();
			const leaf = join(a.persist, "v3/d1/miniflare-D1DatabaseObject/store.sqlite");
			await mkdir(dirname(leaf), { recursive: true });
			await writeFile(leaf, "original canary");
			const destination = join(b.persist, "v3", path);
			await mkdir(dirname(destination), { recursive: true });
			if (hardlink) await link(leaf, destination);
			else await symlink(join(a.persist, "v3", path), destination);
			const m = binding();
			await expect(openFixtureD1(b.persist, b.configPath, m.open)).rejects.toThrow("isolated");
			expect(m.open).not.toHaveBeenCalled();
			expect(await readFile(leaf, "utf8")).toBe("original canary");
		},
	);

	it("accepts ordinary nested directories and singly linked SQLite files", async () => {
		const f = await layout();
		const leaf = join(f.persist, "v3/d1/miniflare-D1DatabaseObject/store.sqlite");
		await mkdir(dirname(leaf), { recursive: true });
		await writeFile(leaf, "normal file");
		const b = binding();
		const session = await openFixtureD1(f.persist, f.configPath, b.open);
		await session.dispose();
		expect(b.dispose).toHaveBeenCalledTimes(1);
	});

	it.each([
		"invalid {",
		JSON.stringify({ ...JSON.parse(safeConfig), dev: { ["remote"]: true } }),
		JSON.stringify({ ...JSON.parse(safeConfig), vectorize: [{ binding: "VEC" }] }),
		JSON.stringify({ ...JSON.parse(safeConfig), routes: [{ pattern: "example.com" }] }),
		JSON.stringify({ ...JSON.parse(safeConfig), domains: ["example.com"] }),
		safeConfig.replace('"binding":"DB"', '"binding":"OTHER"'),
		safeConfig.replace('"d1"', '"other"'),
	])("rejects unsafe configuration before runtime creation", async (config) => {
		const f = await layout(config);
		const b = binding();
		await expect(openFixtureD1(f.persist, f.configPath, b.open)).rejects.toThrow();
		expect(b.open).not.toHaveBeenCalled();
	});

	it("opens an isolated direct SQLite store, enforces _test_marker, and executes queries", async () => {
		const f = await layout();
		const dbDir = join(f.persist, "v3/d1/miniflare-D1DatabaseObject");
		await mkdir(dbDir, { recursive: true });
		const dbPath = join(dbDir, "store.sqlite");
		const seedDb = new DatabaseSync(dbPath);
		seedDb.exec(
			"CREATE TABLE _test_marker (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO _test_marker VALUES ('env', 'test'); CREATE TABLE items (id TEXT PRIMARY KEY);",
		);
		seedDb.close();

		const session = await openDirectSqliteD1(f.persist, f.configPath);
		try {
			await session.exec(["--command", "INSERT INTO items VALUES ('a')"]);
			const rows = JSON.parse(await session.exec(["--command", "SELECT id FROM items", "--json"]));
			expect(rows).toEqual([{ results: [{ id: "a" }], success: true }]);
			await expect(session.exec(["--json"])).rejects.toThrow("fixture SQL");
		} finally {
			await session.dispose();
			await session.dispose();
		}
		await expect(session.exec(["--command", "SELECT 1"])).rejects.toThrow("disposed");

		const badMarker = new DatabaseSync(dbPath);
		badMarker.exec("UPDATE _test_marker SET value = 'production'");
		badMarker.close();
		await expect(openDirectSqliteD1(f.persist, f.configPath)).rejects.toThrow("env=test");
	});
});
