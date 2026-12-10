import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { DEV_VITE_PORT } from "../../scripts/ports";

const webRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(webRoot, "../..");
const generatedBuildInfo = resolve(repoRoot, ".cloudflare/build-info.ts");

function buildInfoPlugin(): Plugin {
	return {
		name: "octo-build-info",
		enforce: "pre",
		apply: "build",
		resolveId(source, importer) {
			if (
				source === "../../lib/build-info" &&
				importer?.endsWith("/routes/live.ts") &&
				existsSync(generatedBuildInfo)
			) {
				return generatedBuildInfo;
			}
			return null;
		},
	};
}

const persistPath = process.env.OCTO_CF_PERSIST_PATH;

export default defineConfig({
	plugins: [
		tailwindcss(),
		buildInfoPlugin(),
		cloudflare({
			persistState: persistPath
				? { path: persistPath }
				: { path: resolve(repoRoot, ".cloudflare/state") },
		}),
	],
	server: {
		host: "127.0.0.1",
		port: DEV_VITE_PORT,
		strictPort: true,
		allowedHosts: ["octo.dev.hexly.ai"],
		hmr: {
			host: "octo.dev.hexly.ai",
			protocol: "wss",
			clientPort: 443,
		},
	},
});
