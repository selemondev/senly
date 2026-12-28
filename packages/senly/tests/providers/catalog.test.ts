import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import { daraja } from "@senly/provider/daraja";
import { evmCatalogEntry } from "@senly/provider/stablecoins/catalog";
import { describe, expect, it } from "vitest";

import { ClockPrompt } from "@/core/payments/clock-prompt";
import {
	describeProviders,
	RESERVED_PROVIDER_SLUGS,
} from "@/core/providers/catalog";
import type { PaymentContext } from "@/core/types/context";
import { createInactivePaymentRegistry } from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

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
		const slugs = describeProviders(PROVIDER_CATALOG).flatMap((provider) =>
			provider.networks.map((network) => network.slug.toUpperCase()),
		);
		expect(slugs.length).toBeGreaterThan(0);
		expect(
			slugs.filter((slug) => RESERVED_PROVIDER_SLUGS.includes(slug)),
		).toEqual([]);
	});
});

describe("catalogue twin factory and adapter ports", () => {
	it("exposes simulated prompts only through the configured clock adapter", () => {
		const twin = ClockPrompt.from(
			"mobile",
			daraja(),
			partialFake<PaymentContext>({}),
		);
		if (!twin) throw new Error("Expected a simulated prompt");
		const live = createTestPaymentRegistry();
		const inactive = createInactivePaymentRegistry();
		try {
			expect(twin.id).toBe("mobile");
			expect(twin.describe().networks.map(({ id }) => id)).toEqual(["mpesa"]);
			expect(twin.collect.send).toBeTypeOf("function");
			expect(twin.collect.query).toBeTypeOf("function");
			expect("simulation" in twin).toBe(false);
			expect("simulation" in live.adapter("daraja")).toBe(false);
			expect(live.has("daraja", "clock")).toBe(false);
			expect(inactive.has("daraja")).toBe(false);
			expect(inactive.has("daraja", "clock")).toBe(false);
		} finally {
			live.shutdown();
			inactive.shutdown();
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
