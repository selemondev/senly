import { RefundStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	operatorApprovalReasons,
	reversalAssetAmount,
} from "@/core/payments/operator-controls";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	createEvmTwin,
	findEvmNetworkById,
} from "@/core/providers/stablecoins";
import type { InternalAdapter } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";

describe("operator approval high_value threshold on SUCCEEDED_LATE and split reversals", () => {
	const baseNet = findEvmNetworkById("base")!;
	const usdc = baseNet.assets.find((asset) => asset.symbol === "USDC")!;
	const twin = createEvmTwin({
		initialHeight: 100n,
		networks: [baseNet],
		transfers: [],
	});
	const registry = new ProviderRegistry().register(twin);

	test("triggers high_value on a $2,000 reversal against a SUCCEEDED_LATE attempt", async () => {
		const adapter = partialFake<InternalAdapter>({
			listPaymentAttemptsForIntent: async () => [
				partialFake({
					status: "SUCCEEDED_LATE",
					network: baseNet.id,
					asset_id: usdc.id,
					asset_amount: 2_000_000_000n,
				}),
			],
			findRefundsByPaymentIntent: async () => [],
		});

		const check = await reversalAssetAmount(
			adapter,
			registry,
			{ id: "pi_late_2000", amount: 200_000 },
			200_000,
		);
		expect(check.assetAmount).toBe(2_000_000_000n);
		expect(check.highValueFrom).not.toBeNull();
		expect(operatorApprovalReasons(check)).toContain("high_value");
	});

	test("triggers high_value when split reversals ($800 prior + $700 new) cross the $1,000 threshold", async () => {
		const adapter = partialFake<InternalAdapter>({
			listPaymentAttemptsForIntent: async () => [
				partialFake({
					status: "SUCCEEDED",
					network: baseNet.id,
					asset_id: usdc.id,
					asset_amount: 2_000_000_000n,
				}),
			],
			findRefundsByPaymentIntent: async () => [
				partialFake({
					id: "ref_part_1",
					status: RefundStatus.SUCCEEDED,
					amount: 80_000,
					provider_metadata: {},
				}),
			],
		});

		const belowCheck = await reversalAssetAmount(
			partialFake<InternalAdapter>({
				listPaymentAttemptsForIntent: adapter.listPaymentAttemptsForIntent,
				findRefundsByPaymentIntent: async () => [],
			}),
			registry,
			{ id: "pi_split_2000", amount: 200_000 },
			80_000,
		);
		expect(operatorApprovalReasons(belowCheck)).not.toContain("high_value");

		const splitCheck = await reversalAssetAmount(
			adapter,
			registry,
			{ id: "pi_split_2000", amount: 200_000 },
			70_000,
		);
		expect(splitCheck.assetAmount).toBe(1_500_000_000n);
		expect(operatorApprovalReasons(splitCheck)).toContain("high_value");
	});
});
