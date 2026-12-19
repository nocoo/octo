import { describe, expect, it } from "bun:test";
import { type Env, resourceEnv, WORKER_BINDINGS } from "./env";

describe("Env", () => {
	it("types optional secrets separately from bindings", () => {
		const env: Env = {
			DB: {} as D1Database,
			FILES: {} as R2Bucket,
			ASSETS: { fetch: () => Promise.resolve(new Response("ok")) } as unknown as Fetcher,
		};
		expect(env.API_KEY_PEPPER).toBeUndefined();
		expect(WORKER_BINDINGS).toEqual(["DB", "FILES", "ASSETS"]);
		expect(resourceEnv("development")).toBe("development");
		expect(resourceEnv("test")).toBe("test");
		expect(resourceEnv("production")).toBe("production");
		expect(resourceEnv(undefined)).toBe("production");
	});
});
