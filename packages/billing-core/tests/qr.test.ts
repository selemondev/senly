import jsQR from "jsqr";
import { describe, expect, it } from "vitest";

import {
	encodeQr,
	isQrFinderModule,
	type QrCode,
	type QrErrorCorrection,
	qrAlignmentCentres,
	qrFinderRegions,
} from "../src/qr";

const LEVELS: readonly QrErrorCorrection[] = ["L", "M", "Q", "H"];

function decode(code: QrCode, scale = 4): string | null {
	const quiet = 4;
	const width = (code.size + quiet * 2) * scale;
	const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
	code.modules.forEach((row, y) => {
		row.forEach((dark, x) => {
			if (!dark) return;
			for (let dy = 0; dy < scale; dy++) {
				for (let dx = 0; dx < scale; dx++) {
					const px = (x + quiet) * scale + dx;
					const py = (y + quiet) * scale + dy;
					const offset = (py * width + px) * 4;
					pixels[offset] = 0;
					pixels[offset + 1] = 0;
					pixels[offset + 2] = 0;
				}
			}
		});
	});
	const result = jsQR(pixels, width, width, {
		inversionAttempts: "dontInvert",
	});
	return result
		? new TextDecoder().decode(new Uint8Array(result.binaryData))
		: null;
}

const SAMPLES = {
	"EVM address": "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
	"Solana address": "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV",
	"EIP-681 URI":
		"ethereum:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48@1/transfer?address=0x8ba1f109551bD432803012645Ac136ddd64DBA72&uint256=7754213",
	"WalletConnect URI":
		"wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303&expiryTimestamp=1705591515",
	"1 byte": "x",
	"100 bytes": "a".repeat(40) + "0123456789".repeat(6),
	"1000 bytes": Array.from({ length: 1000 }, (_, index) =>
		String.fromCharCode(33 + ((index * 7) % 90)),
	).join(""),
	"UTF-8 text": "Paiement reçu — 7.754213 USDC ✓",
};

const BYTE_CAPACITY: Record<QrErrorCorrection, readonly number[]> = {
	L: [
		17, 32, 53, 78, 106, 134, 154, 192, 230, 271, 321, 367, 425, 458, 520, 586,
		644, 718, 792, 858, 929, 1003, 1091, 1171, 1273, 1367, 1465, 1528, 1628,
		1732, 1840, 1952, 2068, 2188, 2303, 2431, 2563, 2699, 2809, 2953,
	],
	M: [
		14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450,
		504, 560, 624, 666, 711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370,
		1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213, 2331,
	],
	Q: [
		11, 20, 32, 46, 60, 74, 86, 108, 130, 151, 177, 203, 241, 258, 292, 322,
		364, 394, 442, 482, 509, 565, 611, 661, 715, 751, 805, 868, 908, 982, 1030,
		1112, 1168, 1228, 1283, 1351, 1423, 1499, 1579, 1663,
	],
	H: [
		7, 14, 24, 34, 44, 58, 64, 84, 98, 119, 137, 155, 177, 194, 220, 250, 280,
		310, 338, 382, 403, 439, 461, 511, 535, 593, 625, 658, 698, 742, 790, 842,
		898, 958, 983, 1051, 1093, 1139, 1219, 1273,
	],
};

const JSQR_MISALIGNED_VERSION = 23;

describe("encodeQr", () => {
	for (const ecc of LEVELS) {
		for (const [name, text] of Object.entries(SAMPLES)) {
			it(`round-trips the ${name} at error correction ${ecc}`, () => {
				const code = encodeQr(text, { ecc });
				expect(code.modules).toHaveLength(code.size);
				expect(decode(code)).toBe(text);
			});
		}
	}

	it("uses error correction M by default", () => {
		const text = SAMPLES["EVM address"];
		expect(encodeQr(text)).toEqual(encodeQr(text, { ecc: "M" }));
	});

	it("picks the smallest version that holds the text", () => {
		expect(encodeQr("x").size).toBe(21);
		expect(encodeQr("a".repeat(14), { ecc: "M" }).size).toBe(21);
		expect(encodeQr("a".repeat(15), { ecc: "M" }).size).toBe(25);
		expect(encodeQr("a".repeat(2953), { ecc: "L" }).size).toBe(177);
	});

	it("rejects text longer than version 40 holds", () => {
		expect(() => encodeQr("a".repeat(2954), { ecc: "L" })).toThrow(RangeError);
		expect(() => encodeQr("a".repeat(1274), { ecc: "H" })).toThrow(RangeError);
	});

	for (const ecc of LEVELS) {
		it(`fills every version to its byte capacity at error correction ${ecc}`, () => {
			BYTE_CAPACITY[ecc].forEach((capacity, index) => {
				const version = index + 1;
				const text = Array.from({ length: capacity }, (_, offset) =>
					String.fromCharCode(48 + ((offset * 13 + version) % 75)),
				).join("");
				const code = encodeQr(text, { ecc });
				expect(code.size).toBe(version * 4 + 17);
				if (!(ecc === "L" && version === JSQR_MISALIGNED_VERSION)) {
					expect(decode(code, 3)).toBe(text);
				}
				if (version < 40) {
					expect(encodeQr(`${text}b`, { ecc }).size).toBe(version * 4 + 21);
				}
			});
		}, 60_000);
	}

	it("places the version 23 alignment patterns at 6, 30, 54, 78 and 102", () => {
		const code = encodeQr("a".repeat(BYTE_CAPACITY.L[22] ?? 0), { ecc: "L" });
		expect(code.size).toBe(109);
		for (const center of [30, 54, 78]) {
			for (let offset = -2; offset <= 2; offset++) {
				expect(code.modules[center - 2]?.[center + offset]).toBe(true);
				expect(code.modules[center + 2]?.[center + offset]).toBe(true);
				expect(code.modules[center - 1]?.[center + offset]).toBe(
					Math.abs(offset) === 2,
				);
			}
			expect(code.modules[center]?.[center]).toBe(true);
		}
	});
});

describe("qrFinderRegions", () => {
	it("returns the three 7×7 corner patterns", () => {
		expect(qrFinderRegions(21)).toEqual([
			{ x: 0, y: 0, size: 7 },
			{ x: 14, y: 0, size: 7 },
			{ x: 0, y: 14, size: 7 },
		]);
	});

	it("marks only finder modules", () => {
		expect(isQrFinderModule(21, 0, 0)).toBe(true);
		expect(isQrFinderModule(21, 6, 6)).toBe(true);
		expect(isQrFinderModule(21, 7, 7)).toBe(false);
		expect(isQrFinderModule(21, 20, 0)).toBe(true);
		expect(isQrFinderModule(21, 20, 20)).toBe(false);
		expect(isQrFinderModule(21, 3, 17)).toBe(true);
	});

	it("matches the dark ring of every encoded finder", () => {
		const code = encodeQr("finder", { ecc: "H" });
		for (const region of qrFinderRegions(code.size)) {
			for (let offset = 0; offset < 7; offset++) {
				expect(code.modules[region.y]?.[region.x + offset]).toBe(true);
				expect(code.modules[region.y + 6]?.[region.x + offset]).toBe(true);
			}
		}
	});
});

describe("qrAlignmentCentres", () => {
	it("returns no centres for version 1", () => {
		expect(qrAlignmentCentres(21)).toEqual([]);
	});

	it("returns the single centre for version 2", () => {
		expect(qrAlignmentCentres(25)).toEqual([{ x: 18, y: 18 }]);
	});

	it("skips the finder corners for version 7", () => {
		expect(qrAlignmentCentres(45)).toHaveLength(6);
	});
});
