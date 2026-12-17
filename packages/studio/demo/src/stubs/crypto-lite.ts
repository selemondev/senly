import { Buffer } from "node:buffer";

import { gcm } from "@noble/ciphers/aes.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";

type Encoding = "utf8" | "hex" | "base64" | "base64url" | "latin1" | "binary";

const HASHES = new Map([
	["sha256", sha256],
	["sha512", sha512],
	["sha1", sha1],
	["md5", md5],
]);

const pick = (algorithm: string) => {
	const hash = HASHES.get(algorithm.toLowerCase().replace("-", ""));
	if (hash === undefined)
		throw new Error(`crypto-lite: unsupported hash ${algorithm}`);
	return hash;
};

const bytes = (data: string | Uint8Array, encoding?: Encoding): Uint8Array =>
	data instanceof Uint8Array ? data : Buffer.from(data, encoding ?? "utf8");

const output = (digest: Uint8Array, encoding?: Encoding) => {
	const buffer = Buffer.from(digest);
	return encoding === undefined ? buffer : buffer.toString(encoding);
};

type Hasher = { update(data: Uint8Array): void; digest(): Uint8Array };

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

const GCM_TAG_BYTES = 16;

const assertAesGcm = (algorithm: string) => {
	if (algorithm.toLowerCase() !== "aes-256-gcm")
		throw new Error(`crypto-lite: unsupported cipher ${algorithm}`);
};

export const createCipheriv = (
	algorithm: string,
	key: Uint8Array,
	iv: Uint8Array,
) => {
	assertAesGcm(algorithm);
	const chunks: Uint8Array[] = [];
	let tag: Uint8Array | null = null;
	return {
		update(data: string | Uint8Array, encoding?: Encoding) {
			chunks.push(bytes(data, encoding));
			return Buffer.alloc(0);
		},
		final() {
			const sealed = gcm(key, iv).encrypt(Buffer.concat(chunks));
			const split = sealed.length - GCM_TAG_BYTES;
			tag = sealed.subarray(split);
			return Buffer.from(sealed.subarray(0, split));
		},
		getAuthTag() {
			if (tag === null)
				throw new Error("crypto-lite: getAuthTag needs final first");
			return Buffer.from(tag);
		},
	};
};

export const createDecipheriv = (
	algorithm: string,
	key: Uint8Array,
	iv: Uint8Array,
) => {
	assertAesGcm(algorithm);
	const chunks: Uint8Array[] = [];
	let tag: Uint8Array | null = null;
	const decipher = {
		setAuthTag(value: Uint8Array) {
			tag = value;
			return decipher;
		},
		update(data: string | Uint8Array, encoding?: Encoding) {
			chunks.push(bytes(data, encoding));
			return Buffer.alloc(0);
		},
		final() {
			if (tag === null)
				throw new Error("crypto-lite: setAuthTag is required before final");
			return Buffer.from(gcm(key, iv).decrypt(Buffer.concat([...chunks, tag])));
		},
	};
	return decipher;
};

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
