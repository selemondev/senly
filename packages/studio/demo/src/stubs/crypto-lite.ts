import { Buffer } from "node:buffer";

// The node:crypto subset core and the lanes call, over @noble/hashes and WebCrypto.
// Ciphers and RSA are left out on purpose: no demo path uses them, and they fail loudly if one ever does.
import { hkdf } from "@noble/hashes/hkdf";
import { hmac } from "@noble/hashes/hmac";
import { md5, sha1 } from "@noble/hashes/legacy";
import { sha256, sha512 } from "@noble/hashes/sha2";

type Encoding = "utf8" | "hex" | "base64" | "base64url" | "latin1" | "binary";

const HASHES = { sha256, sha512, sha1, md5 } as const;

const pick = (algorithm: string) => {
	const hash =
		HASHES[algorithm.toLowerCase().replace("-", "") as keyof typeof HASHES];
	if (hash === undefined)
		throw new Error(`crypto-lite: unsupported hash ${algorithm}`);
	return hash;
};

const bytes = (data: string | Uint8Array, encoding?: Encoding): Uint8Array =>
	typeof data === "string" ? Buffer.from(data, encoding ?? "utf8") : data;

const output = (digest: Uint8Array, encoding?: Encoding) => {
	const buffer = Buffer.from(digest);
	return encoding === undefined ? buffer : buffer.toString(encoding);
};

type Hasher = { update(data: Uint8Array): unknown; digest(): Uint8Array };

const wrap = (hasher: Hasher) => {
	const api = {
		update(data: string | Uint8Array, encoding?: Encoding) {
			hasher.update(bytes(data, encoding));
			return api;
		},
		digest: (encoding?: Encoding) => output(hasher.digest(), encoding),
	};
	return api;
};

export const createHash = (algorithm: string) => wrap(pick(algorithm).create());

export const createHmac = (algorithm: string, key: string | Uint8Array) =>
	wrap(hmac.create(pick(algorithm), bytes(key)));

export const randomBytes = (size: number) =>
	Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(size)));

export const randomUUID = () => globalThis.crypto.randomUUID();

export const randomInt = (min: number, max?: number) => {
	const [low, high] = max === undefined ? [0, min] : [min, max];
	const [value = 0] = globalThis.crypto.getRandomValues(new Uint32Array(1));
	return low + (value % (high - low));
};

export const timingSafeEqual = (a: Uint8Array, b: Uint8Array) => {
	if (a.length !== b.length)
		throw new RangeError("Input buffers must have the same byte length");
	let difference = 0;
	for (let index = 0; index < a.length; index++)
		difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
	return difference === 0;
};

export const hkdfSync = (
	algorithm: string,
	key: Uint8Array,
	salt: Uint8Array,
	info: Uint8Array,
	length: number,
) => hkdf(pick(algorithm), key, salt, info, length).buffer;

const unavailable = (name: string) => (): never => {
	throw new Error(`crypto-lite: ${name} is unavailable in the browser demo`);
};

export const createCipheriv = unavailable("createCipheriv");
export const createDecipheriv = unavailable("createDecipheriv");
export const publicEncrypt = unavailable("publicEncrypt");
export const constants = { RSA_PKCS1_PADDING: 1, RSA_PKCS1_OAEP_PADDING: 4 };
export const webcrypto = globalThis.crypto;

export default {
	createHash,
	createHmac,
	randomBytes,
	randomUUID,
	randomInt,
	timingSafeEqual,
	hkdfSync,
	createCipheriv,
	createDecipheriv,
	publicEncrypt,
	constants,
	webcrypto,
};
