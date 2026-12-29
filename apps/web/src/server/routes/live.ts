import { BUILD_INFO } from "../../lib/build-info";
import { APP_VERSION } from "../../lib/version";
import type { Env } from "../env";
import { readTestMarker } from "../lib/d1";
import { jsonOk } from "../lib/errors";
import { newRequestId } from "../lib/request";

export const LIVE_TIMEOUT_MS = 2_000;

async function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
	const remaining = deadline - Date.now();
	if (remaining <= 0) throw new Error("live_timeout");
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("live_timeout")), remaining);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

export async function liveResponse(
	env: Env,
	request?: Request,
	timeoutMs = LIVE_TIMEOUT_MS,
): Promise<Response> {
	const deadline = Date.now() + timeoutMs;
	const checks: Record<string, "ok" | "error"> = {};
	let healthy = true;

	if (!env.DB) {
		checks.db = "error";
		healthy = false;
		console.error("live_check_missing_binding", "DB");
	} else {
		try {
			const row = await withDeadline(
				env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>(),
				deadline,
			);
			if (row?.ok !== 1) throw new Error("unexpected_result");
			checks.db = "ok";
		} catch (err) {
			checks.db = "error";
			healthy = false;
			console.error("live_check_db_failed", err instanceof Error ? err.message : String(err));
		}
	}

	const checkMarker =
		healthy && (env.RESOURCE_ENV === "test" || env.RESOURCE_ENV === "development");
	const marker = checkMarker
		? await withDeadline(readTestMarker(env.DB), deadline).catch(() => null)
		: null;

	return jsonOk(
		{
			status: healthy ? "ok" : "down",
			name: "octo",
			version: APP_VERSION,
			...BUILD_INFO,
			database: { connected: healthy },
			checks,
			d1_marker: marker,
		},
		healthy ? 200 : 503,
		{
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"x-robots-tag": "noindex",
			"x-octo-version": APP_VERSION,
			...(request ? { "x-request-id": newRequestId(request) } : {}),
		},
	);
}
