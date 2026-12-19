import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { cfVarsViolations, main, parseConfigTextVarKeys, runGateCfVars } from "./gate-cf-vars";

const example = [
	"API_KEY_PEPPER=change-me-api-key-pepper",
	"ATTACHMENT_URL_SECRET=change-me-attachment-url-secret",
	"OCTO_SETTINGS_KEY=change-me-octo-settings-key",
	"RESOURCE_ENV=development",
	"",
].join("\n");

describe("gate:cf-vars", () => {
	it("accepts config without secrets or unknown text vars", () => {
		expect(cfVarsViolations('name: "octo"\n', example)).toEqual([]);
	});

	it("requires secrets in the example file", () => {
		expect(
			cfVarsViolations('name: "octo"\n', "PUBLIC=1\n").some((issue) =>
				issue.includes("API_KEY_PEPPER"),
			),
		).toBe(true);
	});

	it("rejects secrets in cloudflare.config.ts and unknown text vars", () => {
		const issues = cfVarsViolations(
			'env: { API_KEY_PEPPER: { type: "text", value: "x" }, PUBLIC: { type: "text", value: "1" } }\n',
			example,
		);
		expect(issues).toContain("env text var contains secret API_KEY_PEPPER");
		expect(issues.some((issue) => issue.includes("PUBLIC"))).toBe(true);
	});

	it("allows documented non-secret text vars", () => {
		const documented = `${example}PUBLIC=1\n`;
		expect(cfVarsViolations('env: { PUBLIC: { type: "text", value: "1" } }\n', documented)).toEqual(
			[],
		);
		expect(parseConfigTextVarKeys('env: { DB: { type: "d1", name: "octo-db" } }')).toEqual([]);
	});

	it("runs against fixture files", async () => {
		const root = join(tmpdir(), `octo-vars-${Date.now()}`);
		await mkdir(root, { recursive: true });
		const cfg = join(root, "cloudflare.config.ts");
		const ex = join(root, "dev.vars.example");
		await writeFile(cfg, 'export default { worker: { name: "octo" } };\n');
		await writeFile(ex, example);
		try {
			expect(await runGateCfVars(cfg, ex)).toBe(0);
			await writeFile(cfg, 'const API_KEY_PEPPER = "leak";\n');
			expect(await runGateCfVars(cfg, ex)).toBe(1);
			expect(await runGateCfVars()).toBe(0);
			expect(await main()).toBe(0);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
