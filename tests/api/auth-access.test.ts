import { describe, expect, it } from "bun:test";
import {
	b64urlDecode,
	L2_ACCESS_AUD,
	l2AccessIss,
	loadJwksState,
	signAccessJwt,
	tamperJwtSignature,
} from "../../scripts/jwks-stub";
import { L2_JWKS_PORT } from "../../scripts/ports";

const base = process.env.OCTO_E2E ?? "http://127.0.0.1:17059";
const jwksPort = Number(process.env.OCTO_JWKS_PORT ?? L2_JWKS_PORT);

async function whoami(jwt?: string): Promise<Response> {
	const headers: Record<string, string> = {};
	if (jwt) {
		headers["Cf-Access-Jwt-Assertion"] = jwt;
	}
	return fetch(`${base}/api/admin/whoami`, { headers });
}

describe("GET /api/admin/whoami", () => {
	it.each([
		["l3@local", "Zheng Li", true],
		["architie@gmail.com", "Zheng Li", true],
		["l3-null@local", null, false],
		["l3-broken@local", "Zheng Li", true],
	] as const)(
		"uses the server profile fixture for verified identity %s",
		async (email, name, avatar) => {
			const jwt = await signAccessJwt(await loadJwksState(), {
				iss: l2AccessIss(jwksPort),
				aud: L2_ACCESS_AUD,
				exp: Math.floor(Date.now() / 1000) + 3600,
				email,
			});
			const response = await whoami(jwt);
			expect(response.status).toBe(200);
			expect(response.headers.get("Cache-Control")).toBe("no-store");
			expect(await response.json()).toEqual({
				email,
				actor: `admin:${email}`,
				name,
				avatar: avatar ? expect.stringMatching(/^data:image\/png;base64,/) : null,
			});
		},
	);

	it("accepts a valid Access JWT and rejects bad claims", async () => {
		const state = await loadJwksState();
		const iss = l2AccessIss(jwksPort);
		const now = Math.floor(Date.now() / 1000);
		const valid = await signAccessJwt(state, {
			iss,
			aud: L2_ACCESS_AUD,
			exp: now + 3600,
			email: "e2e@local",
		});
		const ok = await whoami(valid);
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({
			email: "e2e@local",
			actor: "admin:e2e@local",
			name: null,
			avatar: null,
		});
		const wrongAud = await signAccessJwt(state, {
			iss,
			aud: "wrong",
			exp: now + 3600,
			email: "e2e@local",
		});
		const wrongIss = await signAccessJwt(state, {
			iss: "https://evil.example",
			aud: L2_ACCESS_AUD,
			exp: now + 3600,
			email: "e2e@local",
		});
		const expired = await signAccessJwt(state, {
			iss,
			aud: L2_ACCESS_AUD,
			exp: now - 120,
			email: "e2e@local",
		});
		const unknownKid = await signAccessJwt(
			state,
			{ iss, aud: L2_ACCESS_AUD, exp: now + 3600, email: "e2e@local" },
			"missing",
		);
		const badSig = tamperJwtSignature(valid);
		expect(b64urlDecode(badSig.split(".")[2] ?? "")).not.toEqual(
			b64urlDecode(valid.split(".")[2] ?? ""),
		);
		for (const jwt of [wrongAud, wrongIss, expired, unknownKid, badSig, undefined]) {
			const res = await whoami(jwt);
			expect(res.status).toBe(401);
			expect(await res.json()).toMatchObject({ error: { code: "unauthenticated" } });
		}
	});
});
