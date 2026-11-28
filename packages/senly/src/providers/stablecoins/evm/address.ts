import { bytesToHex, keccak256 } from "./keccak";

const EVM_HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const EVM_TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export const toEip55Address = (address: string): string => {
	const lower = address.slice(2).toLowerCase();
	const hashHex = bytesToHex(keccak256(new TextEncoder().encode(lower)));
	let out = "0x";
	for (let index = 0; index < lower.length; index += 1) {
		const char = lower[index]!;
		const nibble = Number.parseInt(hashHex[index]!, 16);
		out += nibble >= 8 ? char.toUpperCase() : char;
	}
	return out;
};

export const isValidConfiguredEvmAddress = (value: string): boolean => {
	const trimmed = value.trim();
	if (!EVM_HEX_ADDRESS.test(trimmed)) return false;
	const lower = trimmed.toLowerCase();
	if (lower === ZERO_ADDRESS) return false;
	if (/[a-f]/.test(trimmed) && !/[A-F]/.test(trimmed)) return false;
	return trimmed === toEip55Address(trimmed);
};

export const canonicalEvmAddress = (value: string): string | null => {
	const trimmed = value.trim();
	if (!EVM_HEX_ADDRESS.test(trimmed)) return null;
	const hasLower = /[a-f]/.test(trimmed);
	const hasUpper = /[A-F]/.test(trimmed);
	if (hasLower && hasUpper && trimmed !== toEip55Address(trimmed)) {
		return null;
	}
	return trimmed.toLowerCase();
};

export const evmAddressBody = (canonical: string): string => canonical.slice(2);

export const evmDestinationProblem = (
	value: string,
): "invalid" | "checksum" | "zero_address" | null => {
	const trimmed = value.trim();
	if (!EVM_HEX_ADDRESS.test(trimmed)) return "invalid";
	if (trimmed.toLowerCase() === ZERO_ADDRESS) return "zero_address";
	return trimmed === toEip55Address(trimmed) ? null : "checksum";
};

export const canonicalEvmTransaction = (value: string): string | null => {
	const trimmed = value.trim();
	return EVM_TX_HASH.test(trimmed) ? trimmed.toLowerCase() : null;
};

export const evmSimulatedAccount = (seed: Uint8Array): string =>
	`0x${bytesToHex(keccak256(seed).slice(12))}`;
