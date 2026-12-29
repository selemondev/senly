import { defineChainIdentity } from "../accounts";
import { bytesToHex, keccak256, keccakText } from "../primitives/keccak";

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TRANSACTION_HASH = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export const toEip55Address = (address: string): string => {
	const lower = address.slice(2).toLowerCase();
	const hashHex = keccakText(lower);
	let checksummedAddress = "0x";
	for (let index = 0; index < lower.length; index += 1) {
		const char = lower[index]!;
		const nibble = Number.parseInt(hashHex[index]!, 16);
		checksummedAddress += nibble >= 8 ? char.toUpperCase() : char;
	}
	return checksummedAddress;
};

export const isValidConfiguredAddress = (value: string): boolean => {
	const trimmed = value.trim();
	if (!HEX_ADDRESS.test(trimmed)) return false;
	const lower = trimmed.toLowerCase();
	if (lower === ZERO_ADDRESS) return false;
	if (/[a-f]/.test(trimmed) && !/[A-F]/.test(trimmed)) return false;
	return trimmed === toEip55Address(trimmed);
};

export const canonicalAddress = (value: string): string | null => {
	const trimmed = value.trim();
	if (!HEX_ADDRESS.test(trimmed)) return null;
	const hasLower = /[a-f]/.test(trimmed);
	const hasUpper = /[A-F]/.test(trimmed);
	if (hasLower && hasUpper && trimmed !== toEip55Address(trimmed)) {
		return null;
	}
	return trimmed.toLowerCase();
};

export const addressBody = (canonical: string): string => canonical.slice(2);

export const destinationProblem = (
	value: string,
): "invalid" | "checksum" | "zero_address" | null => {
	const trimmed = value.trim();
	if (!HEX_ADDRESS.test(trimmed)) return "invalid";
	if (trimmed.toLowerCase() === ZERO_ADDRESS) return "zero_address";
	return trimmed === toEip55Address(trimmed) ? null : "checksum";
};

export const canonicalTransaction = (value: string): string | null => {
	const trimmed = value.trim();
	return TRANSACTION_HASH.test(trimmed) ? trimmed.toLowerCase() : null;
};

export const simulatedAccount = (seed: Uint8Array): string =>
	`0x${bytesToHex(keccak256(seed).slice(12))}`;

export const identity = defineChainIdentity({
	canonicalAddress,
	canonicalTransaction,
	addressBody,
	destinationProblem,
	simulatedAccount,
});
