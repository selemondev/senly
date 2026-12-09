import { createRouter } from "better-call";
import { describe, expect, test } from "vitest";

import { createPaymentEndpoint, withServerOnlyRouted } from "@/core/api";

const documented = createPaymentEndpoint(
	"/documented",
	{ method: "GET" },
	async () => ({ ok: true }),
);
const hidden = createPaymentEndpoint(
	"/hidden",
	{ method: "GET", metadata: { hideFromReference: true } },
	async () => ({ ok: true }),
);
// SAFETY: createPaymentEndpoint produces endpoints compatible with better-call's router map.
const endpoints = { documented, hidden } as Parameters<typeof createRouter>[0];

const statusOf = async (
	scope: "all" | "documented" | null,
	path: string,
): Promise<number> => {
	const { handler } = createRouter(
		scope === null ? endpoints : withServerOnlyRouted(endpoints, scope),
		{
			openapi: { disabled: true },
			routerContext: {
				options: { version: "2026-11-26", rateLimit: { enabled: false } },
			},
		},
	);
	return (await handler(new Request(`http://localhost${path}`))).status;
};

describe("server-only routing scope", () => {
	test("hides every server-only route without a dev token", async () => {
		expect(await statusOf(null, "/documented")).toBe(404);
		expect(await statusOf(null, "/hidden")).toBe(404);
	});

	test("opens every server-only route for the full dev scope", async () => {
		expect(await statusOf("all", "/documented")).toBe(200);
		expect(await statusOf("all", "/hidden")).toBe(200);
	});

	test("opens only documented routes for the playground scope", async () => {
		expect(await statusOf("documented", "/documented")).toBe(200);
		expect(await statusOf("documented", "/hidden")).toBe(404);
	});
});
