import { describe, expect, test } from "vitest";

import { isLookAlikeAddress } from "@/core/payments/look-alike-address";
import {
	createSolanaTwin,
	SOLANA_NETWORKS,
} from "@/core/providers/stablecoins";
import {
	canonicalSolanaAddress,
	encodeBase58,
	solanaDestinationProblem,
} from "@/core/providers/stablecoins/solana/address";

const NETWORK = SOLANA_NETWORKS[0]?.id ?? "";
const PAYER = encodeBase58(new Uint8Array(32).fill(7));

const replaceAt = (address: string, index: number, char: string) =>
	`${address.slice(0, index)}${char}${address.slice(index + 1)}`;

const validVariant = (
	candidates: readonly { index: number; char: string }[],
): string => {
	for (const { index, char } of candidates) {
		const variant = replaceAt(PAYER, index, char);
		if (variant !== PAYER && canonicalSolanaAddress(variant) === variant) {
			return variant;
		}
	}
	throw new Error("no valid base58 variant of the payer address");
};

const lookAlike = validVariant(
	[..."23456789ABCDEFGH"].map((char) => ({ index: 20, char })),
);

const caseVariant = validVariant(
	[1, 2, 3].flatMap((index) => {
		const char = PAYER[index] ?? "";
		const flipped =
			char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase();
		return /[A-HJ-NP-Za-km-z]/.test(flipped) && flipped !== char
			? [{ index, char: flipped }]
			: [];
	}),
);

const collect = createSolanaTwin().collect;

const refundDestination = (destination: string) =>
	collect?.refundDestination?.({ network: NETWORK, destination, payer: PAYER });

describe("Solana refund destinations", () => {
	test("refuses a base58 address that shares the payer's first 4 and last 4 characters", () => {
		expect(lookAlike.slice(0, 4)).toBe(PAYER.slice(0, 4));
		expect(lookAlike.slice(-4)).toBe(PAYER.slice(-4));
		expect(isLookAlikeAddress(lookAlike, PAYER)).toBe(true);
		expect(refundDestination(lookAlike)).toEqual({
			kind: "refused",
			reason: "look_alike",
		});
	});

	test("compares base58 bodies case-sensitively, so a first 4 that differs only in case is not a look-alike", () => {
		expect(caseVariant.slice(0, 4).toLowerCase()).toBe(
			PAYER.slice(0, 4).toLowerCase(),
		);
		expect(isLookAlikeAddress(caseVariant, PAYER)).toBe(false);
		expect(refundDestination(caseVariant)).toEqual({
			kind: "accepted",
			address: caseVariant,
			matchesPayer: false,
		});
	});

	test("accepts the payer's own address as matching the payer", () => {
		expect(refundDestination(PAYER)).toEqual({
			kind: "accepted",
			address: PAYER,
			matchesPayer: true,
		});
	});

	test.each([
		["characters outside base58", `0OIl${PAYER.slice(4)}`],
		["a 31-byte value", encodeBase58(new Uint8Array(31).fill(7))],
		["an empty value", ""],
	])("refuses %s as invalid", (_label, destination) => {
		expect(solanaDestinationProblem(destination)).toBe("invalid");
		expect(refundDestination(destination)).toEqual({
			kind: "refused",
			reason: "invalid",
		});
	});

	test("refuses the all-zero address", () => {
		const zero = encodeBase58(new Uint8Array(32));
		expect(solanaDestinationProblem(zero)).toBe("zero_address");
		expect(refundDestination(zero)).toEqual({
			kind: "refused",
			reason: "zero_address",
		});
	});
});
