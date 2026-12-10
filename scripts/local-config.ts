import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import cloudflareConfig from "../apps/web/cloudflare.config";
import { valueHasRemoteTrue } from "./gate-no-remote";
import { DEV_WORKER_PORT } from "./ports";

export const LOCAL_CF_CONFIG = ".cloudflare/local.config.json";

export type LocalWorkerConfig = {
	name: string;
	main: string;
	compatibilityDate: string;
	port: number;
	assets: {
		directory: string;
		binding: "ASSETS";
		runWorkerFirst: string[];
		notFoundHandling: "single-page-application";
	};
	d1: Array<{ binding: string; name: string; id: string }>;
	r2: Array<{ binding: string; name: string }>;
};

export function resolveCloudflareWorkerConfig(mode: "development" | "test" | "production") {
	const raw =
		typeof cloudflareConfig === "function"
			? cloudflareConfig({ mode, isPreview: false })
			: cloudflareConfig;
	if (!raw || typeof raw !== "object" || !("worker" in raw) || !raw.worker) {
		throw new Error("cloudflare.config.ts must define a worker");
	}
	return raw.worker;
}

export function buildLocalWorkerConfig(
	options: {
		mode?: "development" | "test";
		port?: number;
		assetsDir?: string;
		mainPath?: string;
	} = {},
): LocalWorkerConfig {
	const worker = resolveCloudflareWorkerConfig(options.mode ?? "development");
	if (valueHasRemoteTrue(worker)) {
		throw new Error("cloudflare config enables remote bindings");
	}
	const env = (worker.env ?? {}) as Record<string, Record<string, unknown>>;
	const d1: LocalWorkerConfig["d1"] = [];
	const r2: LocalWorkerConfig["r2"] = [];
	for (const [binding, entry] of Object.entries(env)) {
		if (entry.type === "d1" && typeof entry.name === "string" && typeof entry.id === "string") {
			d1.push({ binding, name: entry.name, id: entry.id });
		} else if (entry.type === "r2" && typeof entry.name === "string") {
			r2.push({ binding, name: entry.name });
		}
	}
	return {
		name: worker.name,
		main: options.mainPath ?? "apps/web/src/server/index.ts",
		compatibilityDate: worker.compatibilityDate,
		port: options.port ?? DEV_WORKER_PORT,
		assets: {
			directory: options.assetsDir ?? "./apps/web/.cloudflare/output/v1/workers/default/assets",
			binding: "ASSETS",
			runWorkerFirst: Array.isArray(worker.assets?.runWorkerFirst)
				? [...worker.assets.runWorkerFirst]
				: [],
			notFoundHandling: "single-page-application",
		},
		d1,
		r2,
	};
}

export function writeLocalRuntimeConfig(cwd: string, port = DEV_WORKER_PORT): string {
	const dest = join(cwd, LOCAL_CF_CONFIG);
	mkdirSync(dirname(dest), { recursive: true });
	const config = buildLocalWorkerConfig({ mode: "development", port });
	writeFileSync(dest, `${JSON.stringify(config, null, 2)}\n`);
	return dest;
}
