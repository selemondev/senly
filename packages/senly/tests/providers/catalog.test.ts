import { describe, expect, it } from "vitest";

import {
	darajaCatalogEntry,
	describeProviders,
	evmCatalogEntry,
	PROVIDER_CATALOG,
	RESERVED_PROVIDER_SLUGS,
} from "@/core/providers/catalog";
import type { InternalAdapter } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import {
	createTestDarajaAdapter,
	createTestInactiveDarajaAdapter,
} from "@/test-support/daraja";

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

describe("catalogue twin factory and adapter ports", () => {
	it("obtains the Daraja twin through darajaCatalogEntry.twin() and exposes no simulation port on any adapter", async () => {
		const entry = PROVIDER_CATALOG.find((item) => item.key === "daraja");
		expect(entry).toBe(darajaCatalogEntry);
		expect(darajaCatalogEntry.twin).toBeTypeOf("function");

		// SAFETY: constructing the Daraja twin stores these dependencies without invoking them.
		const twin = await darajaCatalogEntry.twin({
			testClockId: "tclk_catalog_twin",
			internalAdapter: {} as InternalAdapter,
			deliver: async () => new Response(null, { status: 200 }),
			queues: {} as InternalQueues,
			redis: { get: async () => null, set: async () => {} },
			getBaseURL: () => "http://127.0.0.1:0",
		});
		const live = createTestDarajaAdapter();
		const inactive = createTestInactiveDarajaAdapter({});

		expect(twin.id).toBe("DARAJA");
		expect(twin.collect).toBeDefined();
		expect(twin.inbound).toBeDefined();
		expect(twin.refund).toBeDefined();
		expect(twin.payout).toBeDefined();
		expect(twin.balance).toBeDefined();

		for (const adapter of [live, inactive, twin]) {
			expect("simulation" in adapter).toBe(false);
		}
	});

	it("obtains the EVM twin through evmCatalogEntry.twin() without loading viem and exposes no simulation port", async () => {
		const entry = PROVIDER_CATALOG.find((item) => item.key === "evm");
		expect(entry).toBe(evmCatalogEntry);
		expect(evmCatalogEntry.adapterId).toBe("EVM");
		expect(evmCatalogEntry.browserTransports).toContain("walletconnect");
		expect(evmCatalogEntry.twin).toBeTypeOf("function");

		const twin = await evmCatalogEntry.twin!();

		expect(twin.id).toBe("EVM");
		expect(twin.collect).toBeDefined();
		expect(twin.observe).toBeDefined();
		expect("simulation" in twin).toBe(false);
	});
});
