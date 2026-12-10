import { readFile } from "node:fs/promises";
import { runIfMain } from "./cli";

export const SECRET_VAR_NAMES = [
	"API_KEY_PEPPER",
	"ATTACHMENT_URL_SECRET",
	"OCTO_SETTINGS_KEY",
] as const;

export function parseExampleKeys(text: string): string[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#") && line.includes("="))
		.map((line) => line.slice(0, line.indexOf("=")));
}

export function parseConfigTextVarKeys(configText: string): string[] {
	const keys: string[] = [];
	const matches = configText.matchAll(/\b([A-Z][A-Z0-9_]+)\s*:\s*\{\s*type\s*:\s*["']text["']/g);
	for (const match of matches) {
		if (match[1]) {
			keys.push(match[1]);
		}
	}
	return keys;
}

export function cfVarsViolations(configText: string, example: string): string[] {
	const issues: string[] = [];
	const exampleKeys = new Set(parseExampleKeys(example));
	const varsKeys = parseConfigTextVarKeys(configText);
	for (const secret of SECRET_VAR_NAMES) {
		if (!exampleKeys.has(secret)) {
			issues.push(`dev.vars.example missing ${secret}`);
		}
		if (new RegExp(`\\b${secret}\\b`).test(configText)) {
			issues.push(`cloudflare.config.ts must not contain secret ${secret}`);
		}
	}
	for (const key of varsKeys) {
		if ((SECRET_VAR_NAMES as readonly string[]).includes(key)) {
			issues.push(`env text var contains secret ${key}`);
		} else if (!exampleKeys.has(key)) {
			issues.push(`env text var ${key} is missing from dev.vars.example`);
		}
	}
	return issues;
}

export async function runGateCfVars(
	configPath = "apps/web/cloudflare.config.ts",
	examplePath = "dev.vars.example",
): Promise<number> {
	const configText = await readFile(configPath, "utf8");
	const example = await readFile(examplePath, "utf8");
	const issues = cfVarsViolations(configText, example);
	if (issues.length > 0) {
		for (const issue of issues) {
			console.error(issue);
		}
		return 1;
	}
	console.log("gate:cf-vars passed");
	return 0;
}

export async function main(): Promise<number> {
	return runGateCfVars();
}

await runIfMain(import.meta, main);
