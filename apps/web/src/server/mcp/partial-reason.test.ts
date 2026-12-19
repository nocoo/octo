import { describe, expect, it } from "bun:test";
import { setup } from "./__tests__/app";

describe("MCP search completeness", () => {
	it.each([
		{ query: "团子", partial: false, partial_reason: null },
		{ query: "octopus", partial: false, partial_reason: null },
	])("explains completeness for $query", async ({ query, partial, partial_reason }) => {
		const { call, flush } = await setup();
		const result = await call("search", { query, mode: "fts" });
		expect(result.result.isError).not.toBe(true);
		expect(result.result.structuredContent).toMatchObject({
			channels: { fts: { partial, partial_reason } },
		});
		await flush();
	});

	it("publishes the retired reason as null in the search output schema", async () => {
		const { rpc, flush } = await setup();
		const response = await rpc("tools/list");
		const body = (await response.json()) as {
			result: { tools: Array<{ name: string; outputSchema: unknown }> };
		};
		const schema = JSON.stringify(
			body.result.tools.find((tool) => tool.name === "search")?.outputSchema,
		);
		expect(schema).toContain('"partial_reason"');
		expect(schema).not.toContain('"short_term_scan_limit"');
		await flush();
	});
});
