import { ApiError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import {
	isValidOperatorActor,
	validateOperatorActor,
} from "@/core/payments/operator-actor";
import {
	assetHighValueFrom,
	attemptCarriesBuyerClaim,
	operatorApprovalReasons,
	payerMatchesSender,
} from "@/core/payments/operator-controls";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	createEvmTwin,
	findEvmNetworkById,
} from "@/core/providers/stablecoins";
import { paymentAttemptResponseSchema } from "@/core/schemas";

const SENDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

describe("operator actor", () => {
	it("trims and accepts a 3 to 64 character actor", () => {
		expect(validateOperatorActor("  ops-wanjiku ")).toBe("ops-wanjiku");
		expect(validateOperatorActor("abc")).toBe("abc");
		expect(validateOperatorActor("x".repeat(64))).toBe("x".repeat(64));
	});

	it.each([
		["ab"],
		["x".repeat(65)],
		["studio:dashboard"],
		["Studio:Ops"],
		["   "],
	])("refuses %j with OPERATOR_ACTOR_INVALID", (actor) => {
		expect(isValidOperatorActor(actor)).toBe(false);
		expect(() => validateOperatorActor(actor)).toThrowError(
			expect.objectContaining({ errorCode: "OPERATOR_ACTOR_INVALID" }),
		);
		expect(() => validateOperatorActor(actor)).toThrowError(ApiError);
	});
});

describe("operator approval reasons", () => {
	const usdcOnBase = findEvmNetworkById("base")?.assets[0]?.id ?? "";
	const highValueFrom = assetHighValueFrom(
		new ProviderRegistry().register(createEvmTwin()),
		"base",
		usdcOnBase,
	);

	it("reads high_value_from of the paid asset row through the provider registry", () => {
		expect(highValueFrom).toBe(1_000_000_000n);
	});

	it("needs no approval below 1,000 USDC", () => {
		expect(
			operatorApprovalReasons({ assetAmount: 999_999_999n, highValueFrom }),
		).toEqual([]);
	});

	it("needs a second operator below 1,000 USDC when the attempt carries a buyer's claim", () => {
		const claimed = attemptCarriesBuyerClaim({
			hint_reference: "0xstranger",
			claimed_payer: SENDER,
		});
		expect(claimed).toBe(true);
		expect(
			operatorApprovalReasons({
				buyerClaim: claimed,
				assetAmount: 7_700_000n,
				highValueFrom,
			}),
		).toEqual(["buyer_claim"]);
		expect(
			attemptCarriesBuyerClaim({
				hint_reference: "0xstranger",
				claimed_payer: null,
			}),
		).toBe(true);
		expect(
			attemptCarriesBuyerClaim({ hint_reference: "  ", claimed_payer: "  " }),
		).toBe(false);
	});

	it("stores 1,000 USDC as high_value", () => {
		expect(
			operatorApprovalReasons({ assetAmount: 1_000_000_000n, highValueFrom }),
		).toEqual(["high_value"]);
	});

	it("never stores high_value for a payment whose asset has no high_value_from", () => {
		expect(
			operatorApprovalReasons({
				assetAmount: 10_000_000_000n,
				highValueFrom: null,
			}),
		).toEqual([]);
	});

	it("stores every override flag as its own reason", () => {
		expect(
			operatorApprovalReasons({
				overrideScreening: true,
				confirmCompetingHints: true,
				transferPredatesAttempt: true,
				destinationOverride: true,
				assetAmount: null,
				highValueFrom: null,
			}),
		).toEqual([
			"override_screening",
			"confirm_competing_hints",
			"transfer_predates_attempt",
			"destination_override",
		]);
	});
});

describe("payer_matches_sender", () => {
	it("is claimed whenever the buyer claimed a payer, including when the claim equals the sender", () => {
		expect(payerMatchesSender(SENDER)).toBe("claimed");
		expect(payerMatchesSender(SENDER.toLowerCase())).toBe("claimed");
		expect(
			payerMatchesSender("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"),
		).toBe("claimed");
	});

	it("is none without a claim", () => {
		expect(payerMatchesSender(null)).toBe("none");
		expect(payerMatchesSender("  ")).toBe("none");
	});

	it("accepts only claimed and none in the payment attempt response", () => {
		const field = paymentAttemptResponseSchema.shape.payer_matches_sender;
		expect(field.options).toEqual(["claimed", "none"]);
		expect(field.safeParse("matched").success).toBe(false);
		expect(field.safeParse(undefined).success).toBe(false);
	});
});
