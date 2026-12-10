import { join } from "node:path";
import type { MiniflareOptions } from "miniflare";
import { z } from "zod";
import { valueHasRemoteTrue } from "./gate-no-remote";

const localConfigSchema = z
	.object({
		name: z.string(),
		main: z.string().optional(),
		compatibilityDate: z.string(),
		port: z.number(),
		assets: z.object({
			directory: z.string(),
			binding: z.literal("ASSETS"),
			runWorkerFirst: z.array(z.string()),
			notFoundHandling: z.literal("single-page-application"),
		}),
		d1: z.tuple([z.object({ binding: z.literal("DB"), name: z.string(), id: z.string() })]),
		r2: z.tuple([z.object({ binding: z.literal("FILES"), name: z.string() })]),
		vectorize: z.never().optional(),
		routes: z.never().optional(),
		domains: z.never().optional(),
	})
	.strict();

export function miniflareOptions(
	configJson: string,
	persistTo: string,
	script: string,
	bindings: NodeJS.Dict<string>,
): MiniflareOptions {
	const parsed = JSON.parse(configJson) as unknown;
	if (valueHasRemoteTrue(parsed)) throw new Error("remote bindings are forbidden");
	const config = localConfigSchema.parse(parsed);
	return {
		host: "127.0.0.1",
		port: 0,
		cf: false,
		telemetry: { enabled: false },
		resourcePersistencePath: join(persistTo, "v3"),
		workers: [
			{
				config: {
					name: config.name,
					compatibilityDate: config.compatibilityDate,
					manifest: {
						mainModule: "worker.mjs",
						modules: { "worker.mjs": { type: "esm", contents: script } },
					},
					env: {
						...Object.fromEntries(
							Object.entries(bindings).map(([key, value]) => [
								key,
								{ type: "text" as const, value },
							]),
						),
						DB: { type: "d1", id: config.d1[0].id },
						FILES: { type: "r2", name: config.r2[0].name },
						ASSETS: { type: "worker", worker: "octo-l2-assets" },
					},
				},
				dev: {
					unsafeRegisterWorker: false,
					unsafeDirectSockets: [{ host: "127.0.0.1", port: config.port }],
				},
			},
			{
				config: {
					name: "octo-l2-assets",
					compatibilityDate: config.compatibilityDate,
					manifest: {
						mainModule: "assets.mjs",
						modules: { "assets.mjs": { type: "esm", contents: "export default {}" } },
					},
					assets: {
						directory: config.assets.directory,
						hasUserWorker: false,
						notFoundHandling: config.assets.notFoundHandling,
					},
				},
				dev: { unsafeRegisterWorker: false },
			},
		],
	};
}

export async function bundleWorker(entrypoint: string): Promise<string> {
	const result = await Bun.build({ entrypoints: [entrypoint], target: "browser", format: "esm" });
	const output = result.outputs[0];
	if (!result.success || !output) throw new AggregateError(result.logs, "Worker bundle failed");
	return output.text();
}
