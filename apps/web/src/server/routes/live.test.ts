import { afterEach, describe, expect, it, vi } from "bun:test";
import { APP_VERSION } from "../../lib/version";
import type { Env } from "../env";
import { liveResponse } from "./live";

function envWith(first: unknown | (() => Promise<unknown> | never), resourceEnv?: string): Env {
	const queries: string[] = [];
	const stmt = {
		bind: () => stmt,
		first: async () => {
			if (typeof first === "function") {
				return await (first as () => Promise<unknown>)();
			}
			return first as Record<string, unknown> | null;
		},
	};
	return {
		DB: {
			prepare: (sql: string) => {
				queries.push(sql);
				return stmt;
			},
			queries,
		} as unknown as D1Database & { queries: string[] },
		FILES: {} as R2Bucket,
		ASSETS: { fetch: () => Promise.resolve(new Response("ok")) } as unknown as Fetcher,
		...(resourceEnv ? { RESOURCE_ENV: resourceEnv } : {}),
	};
}

describe("liveResponse", () => {
	afterEach(() => vi.restoreAllMocks());

	it("checks D1 connectivity with required headers and no success logging in production", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const env = envWith({ ok: 1, value: "test" });
		const res = await liveResponse(env, new Request("http://octo.local/api/live"));
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(res.headers.get("x-robots-tag")).toBe("noindex");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(res.headers.get("x-octo-version")).toBe(APP_VERSION);
		expect(res.headers.get("x-request-id")).toBeTruthy();
		expect(await res.json()).toEqual({
			status: "ok",
			name: "octo",
			version: APP_VERSION,
			git_sha: "unknown",
			build_time: "unknown",
			database: { connected: true },
			checks: { db: "ok" },
			d1_marker: null,
		});
		const queries = (env.DB as unknown as { queries: string[] }).queries;
		expect(queries).toEqual(["SELECT 1 AS ok"]);
		expect(log).not.toHaveBeenCalled();
		expect(info).not.toHaveBeenCalled();
	});

	it("returns d1_marker when running in test or development mode", async () => {
		const res = await liveResponse(envWith({ ok: 1, value: "test" }, "test"));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			status: "ok",
			database: { connected: true },
			checks: { db: "ok" },
			d1_marker: "test",
		});
	});

	it("returns 503 down when DB binding is missing", async () => {
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const env = {
			DB: undefined as unknown as D1Database,
			FILES: {} as R2Bucket,
			ASSETS: { fetch: () => Promise.resolve(new Response("ok")) } as unknown as Fetcher,
		};
		const res = await liveResponse(env);
		expect(res.status).toBe(503);
		expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(res.headers.get("x-robots-tag")).toBe("noindex");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await res.json()).toMatchObject({
			status: "down",
			database: { connected: false },
			checks: { db: "error" },
			d1_marker: null,
		});
		expect(errSpy).toHaveBeenCalledWith("live_check_missing_binding", "DB");
	});

	it("returns 503 down without leaking raw error when D1 fails", async () => {
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const res = await liveResponse(
			envWith(() => {
				throw new Error("secret d1 connection string");
			}),
		);
		expect(res.status).toBe(503);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const text = await res.text();
		expect(text).not.toContain("secret d1 connection string");
		expect(JSON.parse(text)).toMatchObject({
			status: "down",
			git_sha: "unknown",
			build_time: "unknown",
			database: { connected: false },
			checks: { db: "error" },
			d1_marker: null,
		});
		expect(errSpy).toHaveBeenCalledWith("live_check_db_failed", "secret d1 connection string");
	});

	it("returns 503 down when D1 probe exceeds shared deadline", async () => {
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const res = await liveResponse(
			envWith(() => new Promise(() => {})),
			undefined,
			15,
		);
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({
			status: "down",
			database: { connected: false },
			checks: { db: "error" },
		});
		expect(errSpy).toHaveBeenCalledWith("live_check_db_failed", "live_timeout");
	});
});
