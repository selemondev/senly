import type { ViemModule } from "@senly/provider/stablecoins";
import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import { afterAll, beforeAll, describe, test } from "vitest";

import { loadCatalogPeer } from "@/core/providers/catalog";
import { adapterConformanceCases } from "@/test-support/conformance/adapter";
import { familyConformanceCases } from "@/test-support/conformance/family";
import {
	anvilUnavailableReason,
	createAnvilHarness,
	type AnvilHarness,
} from "@/test-support/evm/anvil-harness";
import {
	createEvmAdapterConformanceHarness,
	createEvmFamilyConformanceHarness,
	seedAnvilForBaseUsdc,
	type SeededAnvilFixture,
} from "@/test-support/evm/conformance";

const unavailable = anvilUnavailableReason();

describe.skipIf(unavailable !== null)("EVM conformance on real Anvil", () => {
	let anvil: AnvilHarness;
	let fixture: SeededAnvilFixture;

	beforeAll(async () => {
		anvil = await createAnvilHarness({ chainId: 8453, slotsInAnEpoch: 1 });
		// SAFETY: loadCatalogPeer("evm") returns the installed viem module matching ViemModule.
		const viem = (await loadCatalogPeer(
			"evm",
			STABLECOIN_CATALOG,
		)) as ViemModule;
		fixture = await seedAnvilForBaseUsdc(anvil, viem);
	}, 120_000);

	afterAll(async () => {
		await anvil?.teardown();
	}, 30_000);

	test("passes runAdapterConformance on Anvil", async () => {
		const harness = createEvmAdapterConformanceHarness(fixture);
		for (const entry of adapterConformanceCases(harness)) {
			await entry.run();
		}
	}, 120_000);

	test("passes runFamilyConformance on Anvil", async () => {
		const harness = createEvmFamilyConformanceHarness(fixture);
		for (const entry of familyConformanceCases(harness)) {
			await entry.run();
		}
	}, 120_000);
});
