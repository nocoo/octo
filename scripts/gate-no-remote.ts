import { readFile } from "node:fs/promises";
import { runIfMain } from "./cli";
import { collectTsFiles } from "./fs-walk";

const remoteFlag = `${"--"}remote`;
const remoteTrue = /\bremote\s*=\s*true\b|\bremote\s*:\s*true\b/;

export function remoteViolation(text: string): boolean {
	return text.includes(remoteFlag) || remoteTrue.test(text);
}

export function valueHasRemoteTrue(value: unknown): boolean {
	if (Array.isArray(value)) {
		return value.some(valueHasRemoteTrue);
	}
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		if (record.remote === true) {
			return true;
		}
		return Object.values(record).some(valueHasRemoteTrue);
	}
	return false;
}

export async function scanRemote(files: string[]): Promise<string[]> {
	const hits: string[] = [];
	for (const file of files) {
		const text = await readFile(file, "utf8");
		if (remoteViolation(text)) {
			hits.push(file);
		}
	}
	return hits;
}

export async function runGateNoRemote(root = "."): Promise<number> {
	const files = [
		`${root}/apps/web/cloudflare.config.ts`,
		...(await collectTsFiles(`${root}/scripts`)),
		...(await collectTsFiles(`${root}/tests`)),
	];
	const hits = await scanRemote(files);
	if (hits.length > 0) {
		for (const hit of hits) {
			console.error(`${hit}: forbidden remote Cloudflare usage`);
		}
		return 1;
	}
	console.log("gate:no-remote passed");
	return 0;
}

export async function main(): Promise<number> {
	return runGateNoRemote();
}

await runIfMain(import.meta, main);
