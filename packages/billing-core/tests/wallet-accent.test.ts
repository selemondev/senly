import { describe, expect, it } from "vitest";

import { WALLETCONNECT_LOGO } from "../src/stablecoin-networks";
import { dominantColor, logoAccent } from "../src/wallet-accent";

function pixels(
	...runs: [rgba: [number, number, number, number], count: number][]
) {
	return runs
		.flatMap(([rgba, count]) => Array.from({ length: count }, () => rgba))
		.flat();
}

describe("dominantColor", () => {
	it("picks the brand orange over a larger white background and dark outlines", () => {
		const icon = pixels(
			[[255, 255, 255, 255], 600],
			[[255, 92, 22, 255], 300],
			[[20, 20, 20, 255], 100],
		);
		expect(dominantColor(icon)).toBe("#ff5c16");
	});

	it("ignores transparent pixels", () => {
		const icon = pixels([[0, 82, 255, 0], 900], [[171, 159, 242, 255], 100]);
		expect(dominantColor(icon)).toBe("#ab9ff2");
	});

	it("returns null for a grey, black and white icon", () => {
		const icon = pixels(
			[[255, 255, 255, 255], 300],
			[[0, 0, 0, 255], 300],
			[[128, 128, 128, 255], 300],
		);
		expect(dominantColor(icon)).toBeNull();
	});
});

describe("logoAccent", () => {
	it("returns the WalletConnect blue", () => {
		expect(logoAccent(WALLETCONNECT_LOGO)).toBe("#3396ff");
	});
});
