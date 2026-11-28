import { describe, expect, it } from "vitest";

import {
	EVM_NETWORKS,
	SOLANA_NETWORKS,
	TRON_NETWORKS,
} from "@/core/providers/stablecoins/registry";

const NETWORKS = [...EVM_NETWORKS, ...SOLANA_NETWORKS, ...TRON_NETWORKS];

describe("chain windows in the registry", () => {
	it.each(NETWORKS.map((network) => [network.id, network] as const))(
		"%s pins its own transfer window covering its finality",
		(_id, network) => {
			expect(network.window).toEqual({
				expiresAfterMs: 15 * 60_000,
				minExpiresAfterMs: 5 * 60_000,
				watchGraceMs: 60 * 60_000,
				minWatchGraceMs: 10 * 60_000,
				finalityBoundMs: network.expected_wait_seconds.max * 1000,
			});
		},
	);

	it("gives every network a separate window object", () => {
		const windows = new Set(NETWORKS.map((network) => network.window));
		expect(windows.size).toBe(NETWORKS.length);
	});
});
