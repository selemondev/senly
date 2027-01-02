import { afterEach, describe, expect, it, vi } from "vitest";

import {
	CHECKOUT_DEFAULTS,
	checkoutMethodLabel,
	NO_CHECKOUT_FIELD_ERRORS,
	validateCheckoutFields,
} from "../src/checkout";
import {
	explorerTxUrl,
	formatCountdown,
	formatTokenAmount,
	splitAddress,
	stablecoinFeeNote,
	stablecoinFundingLink,
	type StablecoinFundingLinks,
	stablecoinSendFeeNote,
	STABLECOIN_CHECKOUT_DEFAULTS,
	STABLECOIN_COPY_BANNED_WORDS,
	STABLECOIN_WALLET_STEP_COPY,
} from "../src/stablecoin-checkout";
import { fill } from "../src/template";
import {
	SIMULATED_NETWORKS,
	simulatedAttemptView,
} from "./support/wallet-simulation";

describe("checkoutMethodLabel", () => {
	const mobileMoney = { label: "Mobile money", currency: "KES" };
	const stablecoins = { label: "Stablecoins", currency: "USD" };

	it("shows the label alone when every method uses one currency", () => {
		expect(checkoutMethodLabel(mobileMoney, [mobileMoney])).toBe(
			"Mobile money",
		);
		expect(
			checkoutMethodLabel(stablecoins, [stablecoins, { currency: "USD" }]),
		).toBe("Stablecoins");
	});

	it("adds the currency code when the methods span two currencies", () => {
		const methods = [mobileMoney, stablecoins];
		expect(checkoutMethodLabel(mobileMoney, methods)).toBe(
			"Mobile money (KES)",
		);
		expect(checkoutMethodLabel(stablecoins, methods)).toBe("Stablecoins (USD)");
	});

	it("shows the label alone for a method without a currency", () => {
		expect(
			checkoutMethodLabel({ label: "Mobile money" }, [
				mobileMoney,
				stablecoins,
			]),
		).toBe("Mobile money");
	});
});

describe("checkout defaults for stablecoins", () => {
	it("adds the stablecoin strings", () => {
		expect(CHECKOUT_DEFAULTS.stablecoinLabel).toBe("Stablecoins");
		expect(CHECKOUT_DEFAULTS.paymentUnavailableMessage).toBe(
			"Payment is not available right now.",
		);
	});

	it("skips the phone check for a stablecoin payment", () => {
		const messages = {
			emailRequiredMessage: "email required",
			emailInvalidMessage: "email invalid",
			firstNameRequiredMessage: "first required",
			lastNameRequiredMessage: "last required",
			requiredMessage: "phone required",
			invalidMessage: "phone invalid",
			kenyanPhoneMessage: "kenyan phone invalid",
		};
		const values = {
			email: "ada@example.com",
			firstName: "Ada",
			lastName: "Lovelace",
			phoneNumber: "",
		};
		expect(
			validateCheckoutFields(values, messages, "stablecoin", null),
		).toEqual(NO_CHECKOUT_FIELD_ERRORS);
		expect(
			validateCheckoutFields(values, messages, "mobile-money", "mpesa").phone,
		).toBe("phone required");
	});
});

describe("formatTokenAmount", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("places the decimal point exactly", () => {
		expect(formatTokenAmount("7754213", 6)).toBe("7.754213");
		expect(formatTokenAmount("1", 6)).toBe("0.000001");
		expect(formatTokenAmount("0", 6)).toBe("0.000000");
		expect(formatTokenAmount("7750000", 6)).toBe("7.750000");
		expect(formatTokenAmount("000123", 2)).toBe("1.23");
		expect(formatTokenAmount("42", 0)).toBe("42");
	});

	it("keeps every digit of amounts beyond float precision", () => {
		expect(formatTokenAmount("123456789012345678901234567890", 6)).toBe(
			"123456789012345678901234.567890",
		);
		expect(formatTokenAmount("1000000000000000000", 18)).toBe(
			"1.000000000000000000",
		);
	});

	it('uses "." in a locale whose decimal separator is ","', () => {
		const NativeNumberFormat = Intl.NumberFormat;
		vi.spyOn(Intl, "NumberFormat").mockImplementation(
			(_locales, options) => new NativeNumberFormat("de-DE", options),
		);
		vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(function (
			this: number,
		) {
			return NativeNumberFormat.call(null, "de-DE").format(this);
		});
		expect((1.5).toLocaleString()).toBe("1,5");
		expect(formatTokenAmount("7754213", 6)).toBe("7.754213");
	});

	it("rejects amounts that are not base-unit integers", () => {
		expect(() => formatTokenAmount("7.75", 6)).toThrow(RangeError);
		expect(() => formatTokenAmount("-1", 6)).toThrow(RangeError);
		expect(() => formatTokenAmount("", 6)).toThrow(RangeError);
		expect(() => formatTokenAmount("1", -1)).toThrow(RangeError);
	});
});

describe("splitAddress", () => {
	it("splits off the first and last six characters", () => {
		expect(splitAddress("0x8ba1f109551bD432803012645Ac136ddd64DBA72")).toEqual({
			start: "0x8ba1",
			middle: "f109551bD432803012645Ac136ddd6",
			end: "4DBA72",
		});
	});

	it("never repeats characters in a short address", () => {
		expect(splitAddress("0x12345678")).toEqual({
			start: "0x1234",
			middle: "",
			end: "5678",
		});
		expect(splitAddress("abcdef123456")).toEqual({
			start: "abcdef",
			middle: "",
			end: "123456",
		});
		expect(splitAddress("")).toEqual({ start: "", middle: "", end: "" });
	});
});

describe("formatCountdown", () => {
	it("formats minutes and seconds", () => {
		expect(formatCountdown(872_000)).toBe("14:32");
		expect(formatCountdown(59_000)).toBe("0:59");
		expect(formatCountdown(60_000)).toBe("1:00");
	});

	it("rounds up partial seconds", () => {
		expect(formatCountdown(871_001)).toBe("14:32");
		expect(formatCountdown(1)).toBe("0:01");
	});

	it("clamps at 0:00", () => {
		expect(formatCountdown(0)).toBe("0:00");
		expect(formatCountdown(-5_000)).toBe("0:00");
		expect(formatCountdown(Number.NaN)).toBe("0:00");
	});

	it("adds hours past sixty minutes", () => {
		expect(formatCountdown(3_723_000)).toBe("1:02:03");
	});
});

describe("explorerTxUrl", () => {
	it("fills the transaction id into an https template", () => {
		expect(explorerTxUrl("https://basescan.org/tx/{tx}", "0xabc123")).toBe(
			"https://basescan.org/tx/0xabc123",
		);
	});

	it("encodes the transaction id", () => {
		expect(explorerTxUrl("https://example.org/tx/{tx}", "a/b?c")).toBe(
			"https://example.org/tx/a%2Fb%3Fc",
		);
	});

	it("returns null for anything but https", () => {
		expect(explorerTxUrl("http://basescan.org/tx/{tx}", "0xabc")).toBeNull();
		expect(explorerTxUrl("javascript:alert({tx})", "1")).toBeNull();
		expect(explorerTxUrl("{tx}", "javascript:alert(1)")).toBeNull();
		expect(explorerTxUrl("data:text/html,{tx}", "x")).toBeNull();
		expect(explorerTxUrl("/tx/{tx}", "0xabc")).toBeNull();
	});

	it("returns null without a placeholder or a transaction id", () => {
		expect(explorerTxUrl("https://basescan.org/tx/", "0xabc")).toBeNull();
		expect(explorerTxUrl("https://basescan.org/tx/{tx}", "")).toBeNull();
	});
});

function copyEntries(): [string, string][] {
	const { walletStepCopy, ...steps } = STABLECOIN_CHECKOUT_DEFAULTS;
	return [
		...Object.entries(steps),
		...Object.entries(walletStepCopy).map(([key, text]): [string, string] => [
			`walletStepCopy.${key}`,
			text,
		]),
	];
}

function bannedWords(text: string): string[] {
	return STABLECOIN_COPY_BANNED_WORDS.filter((word) =>
		new RegExp(`\\b${word}\\b`, "i").test(text),
	);
}

describe("stablecoin copy audit", () => {
	it("keeps every default string free of banned words", () => {
		const offenders = copyEntries().flatMap(([key, text]) =>
			bannedWords(text).map((word) => `${key}: ${word}`),
		);
		expect(offenders).toEqual([]);
	});

	it("fills templates with the template helper", () => {
		expect(
			fill(STABLECOIN_WALLET_STEP_COPY.approveBody, {
				wallet: "Rabby",
				amount: "7.754213",
				asset: "USDC",
				first6: "0x8ba1",
				last6: "4DBA72",
			}),
		).toBe(
			"Check that Rabby shows 7.754213 USDC to an address that starts with 0x8ba1 and ends with 4DBA72, then approve.",
		);
		expect(
			fill(STABLECOIN_CHECKOUT_DEFAULTS.networkDelayedNote, {
				network: "Base",
			}),
		).toBe("Base is delayed");
		expect(
			fill(STABLECOIN_CHECKOUT_DEFAULTS.reservedFor, {
				time: "14:32",
			}),
		).toBe("Amount reserved for 14:32");
	});
});

describe("stablecoin fee lines", () => {
	const tron = { family: "tron", feeAsset: "TRX" };
	const base = { family: "evm", feeAsset: "ETH" };

	it("explains energy and bandwidth on Tron, on the network row and on the Send step", () => {
		const line =
			"Network fee paid in TRX. Sending USDT on Tron uses energy and bandwidth, which cost TRX.";
		expect(stablecoinFeeNote(tron, "USDT")).toBe(line);
		expect(stablecoinSendFeeNote(tron, "USDT")).toBe(line);
	});

	it("keeps the short network-row line and adds no Send step line on other families", () => {
		expect(stablecoinFeeNote(base, "USDC")).toBe("Network fee paid in ETH.");
		expect(stablecoinSendFeeNote(base, "USDC")).toBeNull();
	});
});

describe("stablecoinFundingLink", () => {
	const network = SIMULATED_NETWORKS[0]!;
	const asset = network.assets[0]!;
	const attempt = simulatedAttemptView();
	const context = {
		network,
		asset,
		attempt,
		note: "insufficient_funds",
		txId: null,
	} as const;
	const href = "https://funding.example/base?from=eth#review";
	const links = { [network.id]: { [asset.assetId]: href } };

	it("matches exact keys case-sensitively and accepts Base USDC by symbol", () => {
		expect(stablecoinFundingLink(links, "ready", context, 1)).toEqual({
			href,
			hostname: "funding.example",
		});
		expect(
			stablecoinFundingLink({ base: { USDC: href } }, "ready", context, 1),
		).toEqual({ href, hostname: "funding.example" });
		const missingLinks: (StablecoinFundingLinks | undefined)[] = [
			undefined,
			{},
			{ base: { usdc: href } },
			{ ethereum: { [asset.assetId]: href } },
			{ base: { [asset.assetId.toLowerCase()]: href } },
		];
		for (const missing of missingLinks) {
			expect(stablecoinFundingLink(missing, "ready", context, 1)).toBeNull();
		}
	});

	it("rejects ambiguous symbols and assets that only claim to be Base USDC", () => {
		const shorthand = { base: { USDC: href } };
		const unknown = { ...asset, assetId: `0x${"1".repeat(40)}` };
		for (const selected of [
			unknown,
			{ ...asset, assetId: "USDC" },
			{ ...asset, decimals: 18 },
			{ ...asset, assetId: `eip155:1/erc20:${asset.assetId.toLowerCase()}` },
		]) {
			const payment = {
				...context,
				asset: selected,
				network: { ...network, assets: [selected] },
			};
			expect(stablecoinFundingLink(shorthand, "ready", payment, 1)).toBeNull();
		}
		for (const change of [
			{ assets: [asset, unknown] },
			{ assets: [unknown] },
			{ chainId: "1" },
			{ family: "solana" },
		]) {
			const payment = { ...context, network: { ...network, ...change } };
			expect(stablecoinFundingLink(shorthand, "ready", payment, 1)).toBeNull();
		}
	});

	it("keeps custom asset IDs and gives exact destinations precedence", () => {
		const custom = { ...asset, assetId: "custom:token" };
		const payment = {
			...context,
			asset: custom,
			network: { ...network, assets: [custom] },
		};
		const exact = { base: { [custom.assetId]: href } };
		expect(stablecoinFundingLink(exact, "ready", payment, 1)).toEqual({
			href,
			hostname: "funding.example",
		});
		const both = { base: { USDC: "https://other.example/", ...links.base } };
		expect(stablecoinFundingLink(both, "ready", context, 1)).toEqual({
			href,
			hostname: "funding.example",
		});
		const unsafe = {
			base: { USDC: href, [asset.assetId]: "http://other.example/" },
		};
		expect(stablecoinFundingLink(unsafe, "ready", context, 1)).toBeNull();
	});

	it("matches the built-in Base USDC asset ID including its prefix", () => {
		const address = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
		const assetId = `eip155:8453/erc20:${address}`;
		const usdc = { ...asset, assetId };
		const base = {
			...context,
			network: { ...network, assets: [usdc] },
			asset: usdc,
		};
		expect(
			stablecoinFundingLink({ base: { [assetId]: href } }, "ready", base, 1),
		).toEqual({ href, hostname: "funding.example" });
		expect(
			stablecoinFundingLink({ base: { USDC: href } }, "ready", base, 1),
		).toEqual({ href, hostname: "funding.example" });
		expect(
			stablecoinFundingLink({ base: { [address]: href } }, "ready", base, 1),
		).toBeNull();
	});

	it("rejects malformed, relative, non-HTTPS and credentialed destinations", () => {
		for (const value of [
			"",
			"/base",
			"//funding.example",
			"http://funding.example",
			"https:funding.example",
			"https:///funding.example",
			"https://bad host",
			"https://user:pass@funding.example",
			"javascript:void(0)",
		]) {
			const urls = { base: { [asset.assetId]: value } };
			expect(stablecoinFundingLink(urls, "ready", context, 1)).toBeNull();
			expect(
				stablecoinFundingLink({ base: { USDC: value } }, "ready", context, 1),
			).toBeNull();
		}
	});

	it("requires an active reservation and a token balance error", () => {
		for (const remaining of [null, 0, -1, Number.NaN, Infinity]) {
			expect(
				stablecoinFundingLink(links, "ready", context, remaining),
			).toBeNull();
		}
		for (const note of [
			null,
			"insufficient_fee_funds",
			"transfer_declined",
			"send_failed",
		] as const) {
			expect(
				stablecoinFundingLink(links, "ready", { ...context, note }, 1),
			).toBeNull();
		}
		for (const step of [
			"submitted",
			"awaiting_signature",
			"expired",
		] as const) {
			expect(stablecoinFundingLink(links, step, context, 1)).toBeNull();
		}
	});

	it("hides stale links when a poll or the wallet reports a different payment state", () => {
		for (const change of [
			{ txId: "sent" },
			{ asset: null },
			{ network: null },
			{ attempt: null },
			{ attempt: { ...attempt, network: "ethereum" } },
			{ attempt: { ...attempt, asset: "USDT" } },
			{ attempt: { ...attempt, stage: "detected" } },
			{ attempt: { ...attempt, stage: "expired" } },
			{ attempt: { ...attempt, txId: "sent" } },
			{ attempt: { ...attempt, networkDelayed: true } },
		] as const) {
			expect(
				stablecoinFundingLink(links, "ready", { ...context, ...change }, 1),
			).toBeNull();
		}
	});
});
