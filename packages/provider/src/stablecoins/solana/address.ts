import { createHash } from "node:crypto";

import { defineChainIdentity } from "../accounts";
import { decodeFixedBase58, encodeBase58 } from "../primitives/base58";

const ADDRESS_BYTES = 32;
const SIGNATURE_BYTES = 64;
const SIMULATED_ACCOUNT_DOMAIN = "senly:solana:simulated-account:";
const REFERENCE_DOMAIN = "senly:solana:reference:";

const decodesTo = (value: string, length: number): boolean => {
	const bytes = decodeFixedBase58(value, length);
	return bytes !== null && encodeBase58(bytes) === value;
};

export const canonicalAddress = (value: string): string | null => {
	const trimmed = value.trim();
	return decodesTo(trimmed, ADDRESS_BYTES) ? trimmed : null;
};

const ZERO_ADDRESS = encodeBase58(new Uint8Array(ADDRESS_BYTES));

export const destinationProblem = (
	value: string,
): "invalid" | "zero_address" | null => {
	const address = canonicalAddress(value);
	if (address === null) return "invalid";
	return address === ZERO_ADDRESS ? "zero_address" : null;
};

export const isSignature = (value: string): boolean =>
	decodesTo(value, SIGNATURE_BYTES);

export const canonicalTransaction = (value: string): string | null => {
	const trimmed = value.trim();
	return decodesTo(trimmed, SIGNATURE_BYTES) ? trimmed : null;
};

export const simulatedAccount = (seed: Uint8Array): string =>
	encodeBase58(
		createHash("sha256").update(SIMULATED_ACCOUNT_DOMAIN).update(seed).digest(),
	);

export const createReference = (entropy: Uint8Array): string =>
	encodeBase58(
		createHash("sha256").update(REFERENCE_DOMAIN).update(entropy).digest(),
	);

export const identity = defineChainIdentity({
	canonicalAddress,
	canonicalTransaction,
	addressBody: (value) => value,
	destinationProblem,
	simulatedAccount,
});
