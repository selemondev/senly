const BASE58_ALPHABET =
	"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_INDEX = new Map(
	[...BASE58_ALPHABET].map((char, index) => [char, BigInt(index)]),
);

export const encodeBase58 = (bytes: Uint8Array): string => {
	let value = 0n;
	for (const byte of bytes) value = (value << 8n) | BigInt(byte);
	let base58Text = "";
	while (value > 0n) {
		base58Text = BASE58_ALPHABET[Number(value % 58n)]! + base58Text;
		value /= 58n;
	}
	for (const byte of bytes) {
		if (byte !== 0) break;
		base58Text = `1${base58Text}`;
	}
	return base58Text;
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

export function decodeFixedBase58(text: string, byteLength: number) {
	if (
		text.length < byteLength ||
		text.length > Math.ceil((byteLength * 8) / Math.log2(58))
	)
		return null;
	const bytes = decodeBase58(text);
	return bytes?.length === byteLength ? bytes : null;
}
