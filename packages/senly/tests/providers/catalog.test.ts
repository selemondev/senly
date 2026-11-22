import { describe, expect, it } from "vitest";

import {
	describeProviders,
	RESERVED_PROVIDER_SLUGS,
} from "@/core/providers/catalog";

describe("provider network slugs", () => {
	it("reserves the SENLY_ prefixes Senly reads or reports", () => {
		expect(RESERVED_PROVIDER_SLUGS).toEqual([
			"URL",
			"TUNNEL",
			"TELEMETRY",
			"STUDIO",
			"RUNTIME",
			"RELAY",
			"VERSION",
			"INTROSPECT",
			"WEBHOOK",
			"INTAKE",
			"X402",
			"STABLECOIN",
			"WALLETCONNECT",
			"FX",
		]);
	});

	it("never uses a reserved prefix", () => {
		const slugs = describeProviders().flatMap((provider) =>
			provider.networks.map((network) => network.slug.toUpperCase()),
		);
		expect(slugs.length).toBeGreaterThan(0);
		expect(
			slugs.filter((slug) => RESERVED_PROVIDER_SLUGS.includes(slug)),
		).toEqual([]);
	});
});
