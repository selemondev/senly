import { createHash } from "node:crypto";

import { defineChainIdentity } from "../accounts";
import { decodeFixedBase58, encodeBase58 } from "../primitives/base58";

const ADDRESS_PREFIX = 0x41;
const PAYLOAD_BYTES = 21;
const CHECKSUM_BYTES = 4;
const BODY_HEX = /^[0-9a-f]{40}$/;
const TRANSACTION_ID = /^[0-9a-f]{64}$/;
const SIMULATED_ACCOUNT_DOMAIN = "senly:tron:simulated-account:";

const checksum = (payload: Uint8Array): Uint8Array =>
	createHash("sha256")
		.update(createHash("sha256").update(payload).digest())
		.digest()
		.subarray(0, CHECKSUM_BYTES);

const encodeAddressPayload = (payload: Uint8Array): string => {
	const bytes = new Uint8Array(PAYLOAD_BYTES + CHECKSUM_BYTES);
	bytes.set(payload);
	bytes.set(checksum(payload), PAYLOAD_BYTES);
	return encodeBase58(bytes);
};

const payloadFor = (body: Uint8Array): Uint8Array => {
	const payload = new Uint8Array(PAYLOAD_BYTES);
	payload[0] = ADDRESS_PREFIX;
	payload.set(body.subarray(0, PAYLOAD_BYTES - 1), 1);
	return payload;
};

export const canonicalAddress = (value: string): string | null => {
	const trimmed = value.trim();
	const bytes = decodeFixedBase58(trimmed, PAYLOAD_BYTES + CHECKSUM_BYTES);
	if (bytes === null) {
		return null;
	}
	const payload = bytes.subarray(0, PAYLOAD_BYTES);
	if (payload[0] !== ADDRESS_PREFIX) return null;
	const expected = checksum(payload);
	const given = bytes.subarray(PAYLOAD_BYTES);
	if (expected.some((byte, index) => byte !== given[index])) return null;
	return encodeBase58(bytes) === trimmed ? trimmed : null;
};

export const addressBody = (canonical: string): string => {
	const bytes = decodeFixedBase58(canonical, PAYLOAD_BYTES + CHECKSUM_BYTES);
	if (bytes === null) {
		return canonical;
	}
	return Buffer.from(bytes.subarray(1, PAYLOAD_BYTES)).toString("hex");
};

export const addressFromBody = (bodyHex: string): string | null => {
	const body = bodyHex.toLowerCase();
	if (!BODY_HEX.test(body)) return null;
	return encodeAddressPayload(payloadFor(Buffer.from(body, "hex")));
};

export const ZERO_ADDRESS = encodeAddressPayload(
	payloadFor(new Uint8Array(PAYLOAD_BYTES - 1)),
);

export const destinationProblem = (
	value: string,
): "invalid" | "zero_address" | null => {
	const address = canonicalAddress(value);
	if (address === null) return "invalid";
	return address === ZERO_ADDRESS ? "zero_address" : null;
};

export const canonicalTransaction = (value: string): string | null => {
	const trimmed = value.trim().toLowerCase();
	const body = trimmed.startsWith("0x") ? trimmed.slice(2) : trimmed;
	return TRANSACTION_ID.test(body) ? body : null;
};

export const simulatedAccount = (seed: Uint8Array): string =>
	encodeAddressPayload(
		payloadFor(
			createHash("sha256")
				.update(SIMULATED_ACCOUNT_DOMAIN)
				.update(seed)
				.digest(),
		),
	);

export const chainReference = (genesisBlockId: string): string | null => {
	const id = genesisBlockId.toLowerCase();
	if (!TRANSACTION_ID.test(id)) return null;
	return BigInt(`0x${id.slice(-8)}`).toString();
};

export const identity = defineChainIdentity({
	canonicalAddress,
	canonicalTransaction,
	addressBody: (canonical) => canonical.slice(1),
	destinationProblem,
	simulatedAccount,
});
