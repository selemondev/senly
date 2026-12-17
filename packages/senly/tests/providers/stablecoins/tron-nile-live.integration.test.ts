import { describe, expect, test } from "vitest";

import { createTronFamily } from "@/core/providers/stablecoins";
import {
	NILE_ID,
	NILE_USDT,
	nileAsset,
	nileNetwork,
} from "@/test-support/tron/conformance";
import { NILE_RECORDED } from "@/test-support/tron/recorded-http";

const live = process.env.SENLY_TRON_NILE_LIVE === "1";

describe.skipIf(!live)("Tron family on live Nile", () => {
	const family = createTronFamily({
		networks: [
			{
				id: NILE_ID,
				chainReference: "3448148188",
				sources: [
					{
						url: NILE_RECORDED.host,
						apiKey: process.env.SENLY_TRON_NILE_API_KEY ?? null,
					},
				],
				receivingAccount: NILE_RECORDED.merchant,
				assets: [{ id: nileAsset.id, contract: NILE_USDT, decimals: 6 }],
				requestBudget: nileNetwork.request_budget,
			},
		],
		fetchFn: fetch,
	});

	test("reads a solidified head past the recorded one and passes check", async () => {
		const signal = AbortSignal.timeout(30_000);
		const head = await family.finalHead(
			{ network: NILE_ID, source: 0 },
			signal,
		);
		expect(head.height).toBeGreaterThan(BigInt(NILE_RECORDED.head));
		const results = await family.check({ network: NILE_ID, source: 0 }, signal);
		expect(results[0]?.status).toBe("pass");
	}, 60_000);
});
