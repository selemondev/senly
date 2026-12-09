import * as base from "buffer/index.js";

const { Buffer } = base;

type ToString = (encoding?: string, start?: number, end?: number) => string;
// STRUCTURAL: Runtime polyfill wrapper forwarding arbitrary Buffer.from overload arguments.
type BufferFromOverload = (
	value: unknown,
	encodingOrOffset?: unknown,
	length?: number,
) => InstanceType<typeof Buffer>;

const nativeToString: ToString = Buffer.prototype.toString;
// SAFETY: buffer/index.js implements all Buffer.from runtime overloads on one function accepting (value, encodingOrOffset, length).
const nativeFrom = Buffer.from as BufferFromOverload;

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
	// STRUCTURAL: Runtime polyfill wrapper forwarding arbitrary Buffer.from overload arguments.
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
