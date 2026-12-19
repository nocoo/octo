import { describe, expect, it } from "bun:test";
import config from "../apps/web/vite.config";
import { DEV_VITE_PORT } from "./ports";

describe("vite dev config", () => {
	it("binds to the local Caddy dev host and port with strictPort", () => {
		expect(config.server?.host).toBe("127.0.0.1");
		expect(config.server?.port).toBe(DEV_VITE_PORT);
		expect(config.server?.strictPort).toBe(true);
		expect(config.server?.allowedHosts).toContain("octo.dev.hexly.ai");
	});
});
