const KECCAK_ROUNDS = 24;
const RATE_BYTES = 136;
const MASK_64 = (1n << 64n) - 1n;

const ROUND_CONSTANTS: readonly bigint[] = [
	0x0000000000000001n,
	0x0000000000008082n,
	0x800000000000808an,
	0x8000000080008000n,
	0x000000000000808bn,
	0x0000000080000001n,
	0x8000000080008081n,
	0x8000000000008009n,
	0x000000000000008an,
	0x0000000000000088n,
	0x0000000080008009n,
	0x000000008000000an,
	0x000000008000808bn,
	0x800000000000008bn,
	0x8000000000008089n,
	0x8000000000008003n,
	0x8000000000008002n,
	0x8000000000000080n,
	0x000000000000800an,
	0x800000008000000an,
	0x8000000080008081n,
	0x8000000000008080n,
	0x0000000080000001n,
	0x8000000080008008n,
];

const ROTATION_OFFSETS: readonly number[] = [
	0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18,
	2, 61, 56, 14,
];

const PI_INDEX: readonly number[] = [
	0, 10, 20, 5, 15, 16, 1, 11, 21, 6, 7, 17, 2, 12, 22, 23, 8, 18, 3, 13, 14,
	24, 9, 19, 4,
];

const rotl64 = (value: bigint, shift: number): bigint => {
	if (shift === 0) return value;
	const shiftBits = BigInt(shift);
	return ((value << shiftBits) | (value >> (64n - shiftBits))) & MASK_64;
};

const keccakF1600 = (state: bigint[]): void => {
	const columnParity = Array.from({ length: 5 }, (): bigint => 0n);
	const columnDelta = Array.from({ length: 5 }, (): bigint => 0n);
	const rotatedLanes = Array.from({ length: 25 }, (): bigint => 0n);

	for (let round = 0; round < KECCAK_ROUNDS; round += 1) {
		for (let column = 0; column < 5; column += 1) {
			columnParity[column] =
				state[column]! ^
				state[column + 5]! ^
				state[column + 10]! ^
				state[column + 15]! ^
				state[column + 20]!;
		}
		for (let column = 0; column < 5; column += 1) {
			columnDelta[column] =
				columnParity[(column + 4) % 5]! ^
				rotl64(columnParity[(column + 1) % 5]!, 1);
		}
		for (let lane = 0; lane < 25; lane += 1) {
			state[lane] = state[lane]! ^ columnDelta[lane % 5]!;
		}
		for (let lane = 0; lane < 25; lane += 1) {
			rotatedLanes[PI_INDEX[lane]!] = rotl64(
				state[lane]!,
				ROTATION_OFFSETS[lane]!,
			);
		}
		for (let rowOffset = 0; rowOffset < 25; rowOffset += 5) {
			for (let column = 0; column < 5; column += 1) {
				state[rowOffset + column] =
					rotatedLanes[rowOffset + column]! ^
					(~rotatedLanes[rowOffset + ((column + 1) % 5)]! &
						MASK_64 &
						rotatedLanes[rowOffset + ((column + 2) % 5)]!);
			}
		}
		state[0] = state[0]! ^ ROUND_CONSTANTS[round]!;
	}
};

export const keccak256 = (input: Uint8Array): Uint8Array => {
	const state = Array.from({ length: 25 }, (): bigint => 0n);
	const paddedLength = Math.floor(input.length / RATE_BYTES + 1) * RATE_BYTES;
	const padded = new Uint8Array(paddedLength);
	padded.set(input);
	padded[input.length] = 0x01;
	padded[paddedLength - 1] = (padded[paddedLength - 1] ?? 0) | 0x80;

	for (let offset = 0; offset < padded.length; offset += RATE_BYTES) {
		for (let lane = 0; lane < RATE_BYTES / 8; lane += 1) {
			let value = 0n;
			const base = offset + lane * 8;
			for (let byte = 0; byte < 8; byte += 1) {
				value |= BigInt(padded[base + byte]!) << BigInt(byte * 8);
			}
			state[lane] = state[lane]! ^ value;
		}
		keccakF1600(state);
	}

	const output = new Uint8Array(32);
	for (let lane = 0; lane < 4; lane += 1) {
		const value = state[lane]!;
		for (let byte = 0; byte < 8; byte += 1) {
			output[lane * 8 + byte] = Number((value >> BigInt(byte * 8)) & 0xffn);
		}
	}
	return output;
};

export const bytesToHex = (bytes: Uint8Array): string => {
	let hex = "";
	for (const byte of bytes) {
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
};

export const keccakText = (text: string): string =>
	bytesToHex(keccak256(new TextEncoder().encode(text)));
