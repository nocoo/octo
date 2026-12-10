import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadEnv } from "vite";
import { runIfMain } from "./cli";

export function productionViolations(
	configText: string,
	environment: Record<string, string | undefined>,
): string[] {
	const hasConfigBypass =
		/\bACCESS_DEV_BYPASS_EMAIL\s*:\s*\{\s*type\s*:\s*["']text["']\s*,\s*value\s*:\s*["'][^"'\s][^"']*["']/.test(
			configText,
		);
	const envBypass =
		environment.ACCESS_DEV_BYPASS_EMAIL !== undefined &&
		String(environment.ACCESS_DEV_BYPASS_EMAIL).trim() !== "";
	return hasConfigBypass || envBypass
		? ["Production requires ACCESS_DEV_BYPASS_EMAIL to be empty"]
		: [];
}

export async function runGateProduction(root = process.cwd()): Promise<number> {
	const environment = { ...loadEnv("production", join(root, "apps/web"), ""), ...process.env };
	const issues = productionViolations(
		await readFile(join(root, "apps/web/cloudflare.config.ts"), "utf8"),
		environment,
	);
	for (const issue of issues) console.error(issue);
	if (issues.length) return 1;
	console.log("gate:production passed");
	return 0;
}

export async function main(): Promise<number> {
	return runGateProduction();
}

await runIfMain(import.meta, main);
