import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runIfMain } from "./cli";

export async function generateBuildInfo(
	root = process.cwd(),
	command = process.env.CF_BUILD_MODE,
): Promise<number> {
	const production = command === "production" || command === "deploy" || command === "build";
	const info = {
		git_sha: production
			? execFileSync("git", ["rev-parse", "--short", "HEAD"], {
					cwd: root,
					encoding: "utf8",
				}).trim()
			: "unknown",
		build_time: production ? new Date().toISOString() : "unknown",
	};
	await mkdir(join(root, ".cloudflare"), { recursive: true });
	await writeFile(
		join(root, ".cloudflare/build-info.ts"),
		`export const BUILD_INFO = ${JSON.stringify(info)};\n`,
	);
	return 0;
}

export async function main(): Promise<number> {
	return generateBuildInfo();
}

await runIfMain(import.meta, main);
