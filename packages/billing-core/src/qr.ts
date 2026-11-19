export type QrErrorCorrection = "L" | "M" | "Q" | "H";

export type QrCode = {
	size: number;
	modules: boolean[][];
};

export type QrEncodeOptions = {
	/** Error correction level; "H" leaves room for a centred mark. Defaults to "M". */
	ecc?: QrErrorCorrection;
};

export type QrFinderRegion = {
	x: number;
	y: number;
	size: 7;
};

const ECC_INDEX: Record<QrErrorCorrection, number> = { L: 0, M: 1, Q: 2, H: 3 };

const ECC_FORMAT_BITS: Record<QrErrorCorrection, number> = {
	L: 1,
	M: 0,
	Q: 3,
	H: 2,
};

const ECC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
	[
		-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30,
		28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
		30, 30, 30,
	],
	[
		-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26,
		26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
		28, 28, 28,
	],
	[
		-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28,
		26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
		30, 30, 30,
	],
	[
		-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28,
		26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
		30, 30, 30,
	],
];

const ERROR_CORRECTION_BLOCKS: readonly (readonly number[])[] = [
	[
		-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10,
		12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
	],
	[
		-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17,
		17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
	],
	[
		-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23,
		23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68,
	],
	[
		-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25,
		25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77,
		81,
	],
];

const MIN_VERSION = 1;
const MAX_VERSION = 40;

const PENALTY_RUN = 3;
const PENALTY_BLOCK = 3;
const PENALTY_FINDER = 40;
const PENALTY_BALANCE = 10;

function tableValue(
	table: readonly (readonly number[])[],
	ecc: QrErrorCorrection,
	version: number,
): number {
	return table[ECC_INDEX[ecc]]?.[version] ?? -1;
}

function rawDataModules(version: number): number {
	let result = (16 * version + 128) * version + 64;
	if (version >= 2) {
		const alignments = Math.floor(version / 7) + 2;
		result -= (25 * alignments - 10) * alignments - 55;
		if (version >= 7) result -= 36;
	}
	return result;
}

function dataCodewords(version: number, ecc: QrErrorCorrection): number {
	return (
		Math.floor(rawDataModules(version) / 8) -
		tableValue(ECC_CODEWORDS_PER_BLOCK, ecc, version) *
			tableValue(ERROR_CORRECTION_BLOCKS, ecc, version)
	);
}

function byteCountBits(version: number): number {
	return version <= 9 ? 8 : 16;
}

function alignmentPositions(version: number): number[] {
	if (version === 1) return [];
	const count = Math.floor(version / 7) + 2;
	const size = version * 4 + 17;
	const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
	const result = [6];
	for (let position = size - 7; result.length < count; position -= step) {
		result.splice(1, 0, position);
	}
	return result;
}

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
	let value = 1;
	for (let index = 0; index < 255; index++) {
		GF_EXP[index] = value;
		GF_LOG[value] = index;
		value <<= 1;
		if (value & 0x100) value ^= 0x11d;
	}
	for (let index = 255; index < 512; index++) {
		GF_EXP[index] = GF_EXP[index - 255] ?? 0;
	}
}

function gfMultiply(left: number, right: number): number {
	if (left === 0 || right === 0) return 0;
	return GF_EXP[(GF_LOG[left] ?? 0) + (GF_LOG[right] ?? 0)] ?? 0;
}

function reedSolomonDivisor(degree: number): Uint8Array {
	const result = new Uint8Array(degree);
	result[degree - 1] = 1;
	let root = 1;
	for (let step = 0; step < degree; step++) {
		for (let index = 0; index < degree; index++) {
			result[index] =
				gfMultiply(result[index] ?? 0, root) ^ (result[index + 1] ?? 0);
		}
		root = gfMultiply(root, 2);
	}
	return result;
}

function reedSolomonRemainder(
	data: Uint8Array,
	divisor: Uint8Array,
): Uint8Array {
	const result = new Uint8Array(divisor.length);
	for (const byte of data) {
		const factor = byte ^ (result[0] ?? 0);
		result.copyWithin(0, 1);
		result[result.length - 1] = 0;
		for (let index = 0; index < divisor.length; index++) {
			result[index] =
				(result[index] ?? 0) ^ gfMultiply(divisor[index] ?? 0, factor);
		}
	}
	return result;
}

function encodeData(
	bytes: Uint8Array,
	version: number,
	ecc: QrErrorCorrection,
): Uint8Array {
	const capacity = dataCodewords(version, ecc);
	const data = new Uint8Array(capacity);
	let bitLength = 0;
	const append = (value: number, length: number) => {
		for (let bit = length - 1; bit >= 0; bit--) {
			if ((value >>> bit) & 1) {
				data[bitLength >>> 3] =
					(data[bitLength >>> 3] ?? 0) | (0x80 >>> (bitLength & 7));
			}
			bitLength++;
		}
	};
	append(0b0100, 4);
	append(bytes.length, byteCountBits(version));
	for (const byte of bytes) append(byte, 8);
	append(0, Math.min(4, capacity * 8 - bitLength));
	bitLength = Math.ceil(bitLength / 8) * 8;
	for (let pad = 0xec; bitLength < capacity * 8; pad ^= 0xec ^ 0x11) {
		append(pad, 8);
	}
	return data;
}

function addErrorCorrection(
	data: Uint8Array,
	version: number,
	ecc: QrErrorCorrection,
): Uint8Array {
	const blockCount = tableValue(ERROR_CORRECTION_BLOCKS, ecc, version);
	const eccLength = tableValue(ECC_CODEWORDS_PER_BLOCK, ecc, version);
	const rawCodewords = Math.floor(rawDataModules(version) / 8);
	const shortBlocks = blockCount - (rawCodewords % blockCount);
	const shortDataLength = Math.floor(rawCodewords / blockCount) - eccLength;
	const divisor = reedSolomonDivisor(eccLength);

	const dataBlocks: Uint8Array[] = [];
	const eccBlocks: Uint8Array[] = [];
	for (let block = 0, offset = 0; block < blockCount; block++) {
		const length = shortDataLength + (block < shortBlocks ? 0 : 1);
		const slice = data.subarray(offset, offset + length);
		offset += length;
		dataBlocks.push(slice);
		eccBlocks.push(reedSolomonRemainder(slice, divisor));
	}

	const result = new Uint8Array(rawCodewords);
	let position = 0;
	for (let index = 0; index <= shortDataLength; index++) {
		for (const block of dataBlocks) {
			if (index < block.length) result[position++] = block[index] ?? 0;
		}
	}
	for (let index = 0; index < eccLength; index++) {
		for (const block of eccBlocks) result[position++] = block[index] ?? 0;
	}
	return result;
}

class Matrix {
	readonly size: number;
	readonly dark: Uint8Array;
	readonly reserved: Uint8Array;

	constructor(size: number) {
		this.size = size;
		this.dark = new Uint8Array(size * size);
		this.reserved = new Uint8Array(size * size);
	}

	isDark(x: number, y: number): boolean {
		return (
			x >= 0 &&
			y >= 0 &&
			x < this.size &&
			y < this.size &&
			this.dark[y * this.size + x] === 1
		);
	}

	setFunction(x: number, y: number, dark: boolean) {
		this.dark[y * this.size + x] = dark ? 1 : 0;
		this.reserved[y * this.size + x] = 1;
	}
}

function drawFinder(matrix: Matrix, centerX: number, centerY: number) {
	for (let dy = -4; dy <= 4; dy++) {
		for (let dx = -4; dx <= 4; dx++) {
			const x = centerX + dx;
			const y = centerY + dy;
			if (x < 0 || y < 0 || x >= matrix.size || y >= matrix.size) continue;
			const distance = Math.max(Math.abs(dx), Math.abs(dy));
			matrix.setFunction(x, y, distance !== 2 && distance !== 4);
		}
	}
}

function drawAlignment(matrix: Matrix, centerX: number, centerY: number) {
	for (let dy = -2; dy <= 2; dy++) {
		for (let dx = -2; dx <= 2; dx++) {
			matrix.setFunction(
				centerX + dx,
				centerY + dy,
				Math.max(Math.abs(dx), Math.abs(dy)) !== 1,
			);
		}
	}
}

function formatBits(ecc: QrErrorCorrection, mask: number): number {
	const data = (ECC_FORMAT_BITS[ecc] << 3) | mask;
	let remainder = data;
	for (let step = 0; step < 10; step++) {
		remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
	}
	return ((data << 10) | remainder) ^ 0x5412;
}

function drawFormat(matrix: Matrix, ecc: QrErrorCorrection, mask: number) {
	const bits = formatBits(ecc, mask);
	const bit = (index: number) => ((bits >>> index) & 1) === 1;
	const size = matrix.size;
	for (let index = 0; index <= 5; index++)
		matrix.setFunction(8, index, bit(index));
	matrix.setFunction(8, 7, bit(6));
	matrix.setFunction(8, 8, bit(7));
	matrix.setFunction(7, 8, bit(8));
	for (let index = 9; index < 15; index++) {
		matrix.setFunction(14 - index, 8, bit(index));
	}
	for (let index = 0; index < 8; index++) {
		matrix.setFunction(size - 1 - index, 8, bit(index));
	}
	for (let index = 8; index < 15; index++) {
		matrix.setFunction(8, size - 15 + index, bit(index));
	}
	matrix.setFunction(8, size - 8, true);
}

function drawVersion(matrix: Matrix, version: number) {
	if (version < 7) return;
	let remainder = version;
	for (let step = 0; step < 12; step++) {
		remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
	}
	const bits = (version << 12) | remainder;
	for (let index = 0; index < 18; index++) {
		const dark = ((bits >>> index) & 1) === 1;
		const a = matrix.size - 11 + (index % 3);
		const b = Math.floor(index / 3);
		matrix.setFunction(a, b, dark);
		matrix.setFunction(b, a, dark);
	}
}

function drawFunctionPatterns(matrix: Matrix, version: number) {
	const size = matrix.size;
	for (let index = 0; index < size; index++) {
		matrix.setFunction(6, index, index % 2 === 0);
		matrix.setFunction(index, 6, index % 2 === 0);
	}
	drawFinder(matrix, 3, 3);
	drawFinder(matrix, size - 4, 3);
	drawFinder(matrix, 3, size - 4);
	const positions = alignmentPositions(version);
	const last = positions.length - 1;
	positions.forEach((y, row) => {
		positions.forEach((x, column) => {
			const corner =
				(row === 0 && column === 0) ||
				(row === 0 && column === last) ||
				(row === last && column === 0);
			if (!corner) drawAlignment(matrix, x, y);
		});
	});
	drawFormat(matrix, "L", 0);
	drawVersion(matrix, version);
}

function drawCodewords(matrix: Matrix, codewords: Uint8Array) {
	const size = matrix.size;
	let bitIndex = 0;
	const totalBits = codewords.length * 8;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		const upward = ((right + 1) & 2) === 0;
		for (let step = 0; step < size; step++) {
			const y = upward ? size - 1 - step : step;
			for (let offset = 0; offset < 2; offset++) {
				const x = right - offset;
				const index = y * size + x;
				if (matrix.reserved[index] === 1 || bitIndex >= totalBits) continue;
				const byte = codewords[bitIndex >>> 3] ?? 0;
				matrix.dark[index] = (byte >>> (7 - (bitIndex & 7))) & 1;
				bitIndex++;
			}
		}
	}
}

function maskApplies(mask: number, x: number, y: number): boolean {
	switch (mask) {
		case 0:
			return (x + y) % 2 === 0;
		case 1:
			return y % 2 === 0;
		case 2:
			return x % 3 === 0;
		case 3:
			return (x + y) % 3 === 0;
		case 4:
			return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
		case 5:
			return ((x * y) % 2) + ((x * y) % 3) === 0;
		case 6:
			return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
		default:
			return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
	}
}

function applyMask(matrix: Matrix, mask: number) {
	const size = matrix.size;
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const index = y * size + x;
			if (matrix.reserved[index] !== 1 && maskApplies(mask, x, y)) {
				matrix.dark[index] = (matrix.dark[index] ?? 0) ^ 1;
			}
		}
	}
}

const FINDER_LIKE = [
	[true, false, true, true, true, false, true, false, false, false, false],
	[false, false, false, false, true, false, true, true, true, false, true],
] as const;

function linePenalty(read: (index: number) => boolean, size: number): number {
	let penalty = 0;
	let runColor = read(0);
	let runLength = 1;
	for (let index = 1; index <= size; index++) {
		const color = index < size ? read(index) : !runColor;
		if (index < size && color === runColor) {
			runLength++;
			continue;
		}
		if (runLength >= 5) penalty += PENALTY_RUN + (runLength - 5);
		runColor = color;
		runLength = 1;
	}
	for (let start = -10; start < size; start++) {
		for (const pattern of FINDER_LIKE) {
			let matches = true;
			for (let offset = 0; offset < pattern.length && matches; offset++) {
				const index = start + offset;
				const dark = index >= 0 && index < size && read(index);
				matches = dark === pattern[offset];
			}
			if (matches) penalty += PENALTY_FINDER;
		}
	}
	return penalty;
}

function penaltyScore(matrix: Matrix): number {
	const size = matrix.size;
	let penalty = 0;
	for (let y = 0; y < size; y++) {
		penalty += linePenalty((x) => matrix.isDark(x, y), size);
	}
	for (let x = 0; x < size; x++) {
		penalty += linePenalty((y) => matrix.isDark(x, y), size);
	}
	for (let y = 0; y < size - 1; y++) {
		for (let x = 0; x < size - 1; x++) {
			const color = matrix.isDark(x, y);
			if (
				color === matrix.isDark(x + 1, y) &&
				color === matrix.isDark(x, y + 1) &&
				color === matrix.isDark(x + 1, y + 1)
			) {
				penalty += PENALTY_BLOCK;
			}
		}
	}
	let dark = 0;
	for (const module of matrix.dark) dark += module;
	const total = size * size;
	const deviation = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
	penalty += deviation * PENALTY_BALANCE;
	return penalty;
}

function chooseVersion(byteLength: number, ecc: QrErrorCorrection): number {
	for (let version = MIN_VERSION; version <= MAX_VERSION; version++) {
		const bits = 4 + byteCountBits(version) + byteLength * 8;
		if (bits <= dataCodewords(version, ecc) * 8) return version;
	}
	throw new RangeError(
		`The text is ${byteLength} bytes, more than a QR code holds at error correction ${ecc}.`,
	);
}

/** Encodes text as a QR code in byte mode (UTF-8), choosing the smallest version and the mask with the lowest penalty. */
export function encodeQr(text: string, options: QrEncodeOptions = {}): QrCode {
	const ecc = options.ecc ?? "M";
	const bytes = new TextEncoder().encode(text);
	const version = chooseVersion(bytes.length, ecc);
	const size = version * 4 + 17;
	const codewords = addErrorCorrection(
		encodeData(bytes, version, ecc),
		version,
		ecc,
	);

	const base = new Matrix(size);
	drawFunctionPatterns(base, version);
	drawCodewords(base, codewords);

	let best: Matrix | null = null;
	let bestPenalty = Number.POSITIVE_INFINITY;
	for (let mask = 0; mask < 8; mask++) {
		const candidate = new Matrix(size);
		candidate.dark.set(base.dark);
		candidate.reserved.set(base.reserved);
		applyMask(candidate, mask);
		drawFormat(candidate, ecc, mask);
		const penalty = penaltyScore(candidate);
		if (penalty < bestPenalty) {
			best = candidate;
			bestPenalty = penalty;
		}
	}

	const chosen = best ?? base;
	const modules: boolean[][] = [];
	for (let y = 0; y < size; y++) {
		const row: boolean[] = [];
		for (let x = 0; x < size; x++) row.push(chosen.isDark(x, y));
		modules.push(row);
	}
	return { size, modules };
}

/** The three 7×7 finder patterns, for renderers that draw them apart from the dot modules. */
export function qrFinderRegions(size: number): readonly QrFinderRegion[] {
	return [
		{ x: 0, y: 0, size: 7 },
		{ x: size - 7, y: 0, size: 7 },
		{ x: 0, y: size - 7, size: 7 },
	];
}

/** Centre modules of the alignment patterns in a code of this size, excluding the ones the finders cover. */
export function qrAlignmentCentres(
	size: number,
): readonly { x: number; y: number }[] {
	const positions = alignmentPositions((size - 17) / 4);
	const last = positions.length - 1;
	const centres: { x: number; y: number }[] = [];
	for (const [row, y] of positions.entries()) {
		for (const [column, x] of positions.entries()) {
			const finder =
				(row === 0 && column === 0) ||
				(row === 0 && column === last) ||
				(row === last && column === 0);
			if (!finder) centres.push({ x, y });
		}
	}
	return centres;
}

/** Whether the module at (x, y) belongs to one of the finder patterns. */
export function isQrFinderModule(size: number, x: number, y: number): boolean {
	return qrFinderRegions(size).some(
		(region) =>
			x >= region.x &&
			x < region.x + region.size &&
			y >= region.y &&
			y < region.y + region.size,
	);
}
