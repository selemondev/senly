const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;

const two = (value: number) => String(value).padStart(2, "0");

const nairobi = (at: Date) => {
	const local = new Date(at.getTime() + NAIROBI_OFFSET_MS);
	return {
		year: local.getUTCFullYear(),
		month: local.getUTCMonth() + 1,
		day: local.getUTCDate(),
		time: `${two(local.getUTCHours())}${two(local.getUTCMinutes())}${two(local.getUTCSeconds())}`,
	};
};

export const darajaTimestamp = (at: Date): string => {
	const local = nairobi(at);
	return `${local.year}${two(local.month)}${two(local.day)}${local.time}`;
};

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const HEX = "0123456789abcdef";
const TOKEN_ALPHABET = `${UPPER}${UPPER.toLowerCase()}${DIGITS}`;
const RECEIPT_ALPHABET = `${UPPER}${DIGITS}`;

export interface Ids {
	accessToken(): string;
	requestId(): string;
	merchantRequestId(): string;
	checkoutRequestId(at: Date, phone: string): string;
	receipt(at: Date): string;
}

export const createIds = (random: () => number): Ids => {
	const pick = (alphabet: string, length: number) => {
		let out = "";
		for (let index = 0; index < length; index += 1) {
			out += alphabet[Math.floor(random() * alphabet.length)];
		}
		return out;
	};
	return {
		accessToken: () => pick(TOKEN_ALPHABET, 28),
		requestId: () => `${pick(DIGITS, 5)}-${pick(DIGITS, 8)}-${pick(DIGITS, 1)}`,
		merchantRequestId: () =>
			`${pick(HEX, 4)}-${pick(HEX, 4)}-${pick(HEX, 4)}-${pick(HEX, 12)}${pick(DIGITS, 7)}`,
		checkoutRequestId: (at: Date, phone: string) => {
			const local = nairobi(at);
			return `ws_CO_${two(local.day)}${two(local.month)}${local.year}${local.time}${pick(DIGITS, 1)}${phone.slice(3)}`;
		},
		receipt: (at: Date) => {
			const local = nairobi(at);
			return `${UPPER[(local.year - 2006) % 26]}${UPPER[local.month - 1]}${local.day.toString(36).toUpperCase()}${pick(RECEIPT_ALPHABET, 7)}`;
		},
	};
};
