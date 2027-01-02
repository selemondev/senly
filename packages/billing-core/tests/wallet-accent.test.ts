import { describe, expect, it, vi } from "vitest";

import {
	STABLECOIN_NETWORK_LOGOS,
	WALLETCONNECT_LOGO,
} from "../src/stablecoin-networks";
import {
	dominantColor,
	logoAccent,
	walletMark,
	walletAccent,
} from "../src/wallet-accent";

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

it("uses the displayed mark for the loading color", () => {
	const icon = "data:image/png;base64,AA";
	expect(walletMark("Solflare", icon).accent).toBe("#eeda0f");
	expect(walletMark("Solflare Wallet", null).accent).toBe("#eeda0f");
	expect(
		walletMark("Browser", null, STABLECOIN_NETWORK_LOGOS.solana).accent,
	).toBe("#9945FF");
	expect(
		walletMark("Browser", null, STABLECOIN_NETWORK_LOGOS.base).accent,
	).toBe("#0052FF");
	expect(walletMark("WalletConnect", null, WALLETCONNECT_LOGO).accent).toBe(
		logoAccent(WALLETCONNECT_LOGO),
	);
	expect(
		walletMark("Browser", icon, STABLECOIN_NETWORK_LOGOS.base).source,
	).toBe(icon);
});
it("ignores remote wallet images", async () => {
	expect(
		walletMark("Browser", "https://example.com/icon.png").source,
	).toBeNull();
	expect(await walletAccent("https://example.com/icon.png")).toBeNull();
});

it("shares icon decoding across renders without retaining every discovered wallet", async () => {
	const decode = vi.fn(async () => {
		throw new Error("unreadable icon");
	});
	vi.stubGlobal("document", {});
	vi.stubGlobal(
		"Image",
		class {
			decode = decode;
		},
	);
	try {
		const icon = "data:image/png;base64,AA";
		await walletAccent("https://example.com/remote.png");
		expect(decode).not.toHaveBeenCalled();
		await Promise.all([walletAccent(icon), walletAccent(icon)]);
		expect(decode).toHaveBeenCalledTimes(1);
		for (let index = 1; index <= 64; index++) await walletAccent(icon + index);
		await walletAccent(icon);
		expect(decode).toHaveBeenCalledTimes(66);
		const large = icon + "a".repeat(100_000);
		await walletAccent(large);
		await walletAccent(large);
		expect(decode).toHaveBeenCalledTimes(68);
	} finally {
		vi.unstubAllGlobals();
	}
});
