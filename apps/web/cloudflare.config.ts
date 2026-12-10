import { defineConfig } from "cf/config";

export const OCTO_D1_DATABASE_ID = "ea0b54d7-4853-4a5b-9128-405d8aaf97da";

export default defineConfig((ctx) => {
	const isLocal = ctx.mode === "development" || ctx.mode === "test";

	return {
		worker: {
			name: "octo",
			entrypoint: "src/server/index.ts",
			compatibilityDate: "2026-04-01",
			workersDev: false,
			previewUrls: false,
			observability: { enabled: true },
			assets: {
				notFoundHandling: "single-page-application",
				runWorkerFirst: ["/api", "/api/*", "/mcp", "/files", "/files/*"],
			},
			...(isLocal ? {} : { domains: ["octo.hexly.ai"] }),
			triggers: [{ type: "scheduled", schedule: "17 * * * *" }],
			env: {
				ASSETS: { type: "assets" },
				DB: {
					type: "d1",
					name: "octo-db",
					id: OCTO_D1_DATABASE_ID,
				},
				FILES: {
					type: "r2",
					name: "octo-files",
				},
				...(isLocal
					? {
							RESOURCE_ENV: {
								type: "text",
								value: ctx.mode === "test" ? "test" : "development",
							},
						}
					: {
							VEC: {
								type: "vectorize",
								name: "octo-vec-te3-small-1536",
								dev: { remote: false },
							},
						}),
			},
		},
	};
});
