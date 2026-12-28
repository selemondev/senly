import { afterEach, expect, test, vi } from "vitest";

import { accepted } from "./client-fixture";
import { connectDaraja, token } from "./token-provider-fixture";

afterEach(() => vi.unstubAllGlobals());

test.each([
	["400.002.02", "Bad Request - Invalid PhoneNumber", 400, "400.002.02"],
	["400.002.02", "Bad Request - Invalid Amount", 400, "400.002.05"],
	["400.002.02", "Bad Request - Invalid Account Reference", 400, "400.002.05"],
	["400.002.02", "Bad Request - Invalid CallBackURL", 400, "400.002.05"],
	[
		"500.001.1001",
		"Unable to lock subscriber, a transaction is already in process for the current subscriber",
		500,
		"500.001.1001",
	],
] as const)(
	"five customer refusals for %s (%s) do not block another customer's prompt",
	async (errorCode, errorMessage, status, providerCode) => {
		const phones: string[] = [];
		const { prompt } = await connectDaraja((_url, init) => {
			if (init.method === "GET") return token();
			const phone = JSON.parse(String(init.body)).PhoneNumber;
			phones.push(phone);
			return phone === "254722000006"
				? accepted()
				: Response.json({ errorCode, errorMessage }, { status });
		});
		const rejected = await Promise.all(
			Array.from({ length: 5 }, (_, i) =>
				prompt(`pi_${i + 1}`, `25472200000${i + 1}`),
			),
		);
		expect(rejected).toEqual(Array(5).fill({ kind: "refused", providerCode }));
		await expect(prompt("pi_6", "254722000006")).resolves.toMatchObject({
			kind: "started",
			providerReference: "ws_CO_1",
		});
		expect(phones).toHaveLength(6);
		expect(phones.at(-1)).toBe("254722000006");
	},
);
