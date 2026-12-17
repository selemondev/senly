import { createHash } from "node:crypto";

const BASE58_ALPHABET =
	"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_INDEX = new Map(
	[...BASE58_ALPHABET].map((char, index) => [char, BigInt(index)]),
);
const ADDRESS_BYTES = 32;
const SIGNATURE_BYTES = 64;
const SIMULATED_ACCOUNT_DOMAIN = "senly:solana:simulated-account:";
const REFERENCE_DOMAIN = "senly:solana:reference:";

export const encodeBase58 = (bytes: Uint8Array): string => {
	let value = 0n;
	for (const byte of bytes) value = (value << 8n) | BigInt(byte);
	let out = "";
	while (value > 0n) {
		out = BASE58_ALPHABET[Number(value % 58n)]! + out;
		value /= 58n;
	}
	for (const byte of bytes) {
		if (byte !== 0) break;
		out = `1${out}`;
	}
	return out;
};

export const decodeBase58 = (text: string): Uint8Array | null => {
	if (text === "") return null;
	let value = 0n;
	for (const char of text) {
		const digit = BASE58_INDEX.get(char);
		if (digit === undefined) return null;
		value = value * 58n + digit;
	}
	const body: number[] = [];
	while (value > 0n) {
		body.unshift(Number(value & 0xffn));
		value >>= 8n;
	}
	let leadingZeros = 0;
	while (text[leadingZeros] === "1") leadingZeros += 1;
	const bytes = new Uint8Array(leadingZeros + body.length);
	bytes.set(body, leadingZeros);
	return bytes;
};

const decodesTo = (value: string, length: number): boolean => {
	const bytes = decodeBase58(value);
	return (
		bytes !== null && bytes.length === length && encodeBase58(bytes) === value
	);
};

export const canonicalSolanaAddress = (value: string): string | null => {
	const trimmed = value.trim();
	return decodesTo(trimmed, ADDRESS_BYTES) ? trimmed : null;
};

const ZERO_ADDRESS = encodeBase58(new Uint8Array(ADDRESS_BYTES));

export const solanaDestinationProblem = (
	value: string,
): "invalid" | "zero_address" | null => {
	const address = canonicalSolanaAddress(value);
	if (address === null) return "invalid";
	return address === ZERO_ADDRESS ? "zero_address" : null;
};

export const isSolanaSignature = (value: string): boolean =>
	decodesTo(value, SIGNATURE_BYTES);

export const canonicalSolanaTransaction = (value: string): string | null => {
	const trimmed = value.trim();
	return decodesTo(trimmed, SIGNATURE_BYTES) ? trimmed : null;
};

export const solanaSimulatedAccount = (seed: Uint8Array): string =>
	encodeBase58(
		createHash("sha256").update(SIMULATED_ACCOUNT_DOMAIN).update(seed).digest(),
	);

export const solanaReference = (entropy: Uint8Array): string =>
	encodeBase58(
		createHash("sha256").update(REFERENCE_DOMAIN).update(entropy).digest(),
	);
