import { describe, expect, it } from "bun:test";
import { APP_VERSION } from "../../lib/version";
import type { Env } from "../env";
import { liveResponse } from "./live";

function envWith(first: unknown | (() => never), resourceEnv?: string): Env {
	const queries: string[] = [];
	const stmt = {
		bind: () => stmt,
		first: async () => {
			if (typeof first === "function") {
				(first as () => never)();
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
	it("checks D1 connectivity without querying _test_marker in production", async () => {
		const env = envWith({ n: 1, value: "test" });
		const res = await liveResponse(env);
		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(await res.json()).toEqual({
			status: "ok",
			name: "octo",
			version: APP_VERSION,
			git_sha: "unknown",
			build_time: "unknown",
			database: { connected: true },
			d1_marker: null,
		});
		const queries = (env.DB as unknown as { queries: string[] }).queries;
		expect(queries).toEqual(["SELECT 1 AS n"]);
	});

	it("returns d1_marker when running in test or development mode", async () => {
		const res = await liveResponse(envWith({ n: 1, value: "test" }, "test"));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			status: "ok",
			database: { connected: true },
			d1_marker: "test",
		});
	});

	it("returns 503 uncached when D1 fails", async () => {
		const res = await liveResponse(
			envWith(() => {
				throw new Error("d1 down");
			}),
		);
		expect(res.status).toBe(503);
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(await res.json()).toMatchObject({
			status: "error",
			git_sha: "unknown",
			build_time: "unknown",
			database: { connected: false },
			d1_marker: null,
		});
	});
});
