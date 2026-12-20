import { WebhookVerificationError } from "@senly/errors";
import { subtle } from "uncrypto";

export interface PublicKeyVerification {
	endpointId: string;
	publicKeys: readonly string[];
}

const encoder = new TextEncoder();
// RFC 8410 PKCS#8 wrapper for a raw 32-byte Ed25519 seed.
const prefix = Uint8Array.of(
	0x30,
	0x2e,
	0x02,
	0x01,
	0x00,
	0x30,
	0x05,
	0x06,
	0x03,
	0x2b,
	0x65,
	0x70,
	0x04,
	0x22,
	0x04,
	0x20,
);
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (text: string) =>
	Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function readKey(value: string, kind: "whsk_" | "whpk_") {
	if (!value.startsWith(kind) || !/^[A-Za-z0-9+/]{43}=$/.test(value.slice(5)))
		throw new WebhookVerificationError(
			"Expected a base64 encoded 32-byte " + kind + " key",
			"INVALID_SECRET",
		);
	return decode(value.slice(5));
}

export async function importSigningKey(value: string): Promise<CryptoKey> {
	const seed = readKey(value, "whsk_");
	const bytes = new Uint8Array(prefix.length + 32);
	bytes.set(prefix);
	bytes.set(seed, prefix.length);
	return subtle.importKey("pkcs8", bytes, "Ed25519", false, ["sign"]);
}

export async function generateSigningKeyPair() {
	const pair = await subtle.generateKey({ name: "Ed25519" }, true, [
		"sign",
		"verify",
	]);
	if (!("privateKey" in pair))
		throw new Error("Ed25519 key generation unavailable");
	const pkcs8 = await subtle.exportKey("pkcs8", pair.privateKey);
	const raw = await subtle.exportKey("raw", pair.publicKey);
	return {
		privateKey: "whsk_" + encode(new Uint8Array(pkcs8).slice(-32)),
		publicKey: "whpk_" + encode(new Uint8Array(raw)),
	};
}

const digest = (
	endpointId: string,
	id: string,
	timestamp: number,
	body: string,
) => {
	if (!endpointId || endpointId.includes(".") || !id || id.includes("."))
		throw new WebhookVerificationError(
			"Invalid webhook identifier",
			"VERIFICATION_FAILED",
		);
	return subtle.digest(
		"SHA-256",
		encoder.encode([endpointId, id, timestamp, body].join(".")),
	);
};

export async function signAsymmetric(
	endpointId: string,
	id: string,
	timestamp: number,
	body: string,
	key: CryptoKey,
) {
	if (key.algorithm.name !== "Ed25519" || key.type !== "private")
		throw new Error("Expected an Ed25519 private key");
	const signature = await subtle.sign(
		"Ed25519",
		key,
		await digest(endpointId, id, timestamp, body),
	);
	return "v2a," + encode(new Uint8Array(signature));
}

export async function verifyAsymmetric(
	options: PublicKeyVerification,
	id: string,
	timestamp: number,
	body: string,
	signatures: string,
) {
	if (!options.publicKeys.length)
		throw new WebhookVerificationError(
			"At least one trusted public key is required",
			"INVALID_SECRET",
		);
	const rawKeys = options.publicKeys.map((value) => readKey(value, "whpk_"));
	const keys = await Promise.all(
		rawKeys.map((raw) =>
			subtle.importKey("raw", raw, "Ed25519", false, ["verify"]),
		),
	);
	const hash = await digest(options.endpointId, id, timestamp, body);
	const candidates = signatures
		.split(" ")
		.filter((value) => /^v2a,[A-Za-z0-9+/]{86}==$/.test(value))
		.map((value) => decode(value.slice(4)));
	for (const key of keys) {
		for (const candidate of candidates) {
			if (await subtle.verify("Ed25519", key, candidate, hash)) return;
		}
	}
	throw new WebhookVerificationError(
		"Webhook signature does not match",
		"SIGNATURE_MISMATCH",
	);
}
