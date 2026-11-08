import * as base from "buffer/index.js";

const { Buffer } = base;

type ToString = (encoding?: string, start?: number, end?: number) => string;
type From = (
	value: unknown,
	encodingOrOffset?: unknown,
	length?: number,
) => Uint8Array;

const nativeToString: ToString = Buffer.prototype.toString;
const nativeFrom = Buffer.from as unknown as From;

Object.defineProperty(Buffer.prototype, "toString", {
	configurable: true,
	writable: true,
	value(this: Uint8Array, encoding?: string, start?: number, end?: number) {
		if (encoding !== "base64url")
			return nativeToString.call(this, encoding, start, end);
		return nativeToString
			.call(this, "base64", start, end)
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	},
});

Object.defineProperty(Buffer, "from", {
	configurable: true,
	writable: true,
	value(value: unknown, encodingOrOffset?: unknown, length?: number) {
		return nativeFrom.call(
			Buffer,
			value,
			encodingOrOffset === "base64url" ? "base64" : encodingOrOffset,
			length,
		);
	},
});

const nativeIsEncoding = Buffer.isEncoding;

Object.defineProperty(Buffer, "isEncoding", {
	configurable: true,
	writable: true,
	value: (encoding: string) =>
		encoding.toLowerCase() === "base64url" || nativeIsEncoding(encoding),
});

export { Buffer };
export default base;
