import { expect, test } from "vitest";

import type {
	CheckoutExperience,
	PaymentMethod,
	PaymentMethods,
} from "../src/contract";
import { indexOptions } from "../src/options";
import type { ConnectedProvider } from "../src/provider";

const card: PaymentMethod = {
	name: "Card",
	type: "card",
	flow: "HOSTED",
	currencies: ["KES", "USD"],
};
const bank: PaymentMethod = {
	name: "Bank transfer",
	type: "bank",
	flow: "HOSTED",
	currencies: ["KES"],
};
const stablecoin: PaymentMethod = {
	name: "Stablecoin",
	type: "stablecoin",
	flow: "PAYER_TRANSFER",
	currencies: ["USD"],
};

function entry(
	key: string,
	methods: PaymentMethods,
	experience: CheckoutExperience = "default",
) {
	const provider: ConnectedProvider = {
		id: "gateway",
		key,
		mode: "test",
		methods,
		checkout: { experience },
		callbacks: [],
	};
	return { provider, name: "Example Gateway" };
}

test("default checkout preserves configured channels and groups only handoffs in the selected currency", () => {
	const options = indexOptions([
		entry("local", { wire: bank, credit: card }, "provider"),
		entry("chain", {
			card: { ...stablecoin, network: "base", asset: "USDC", name: "USD Coin" },
			wallet: { ...stablecoin, network: "base", asset: "USDT", name: "Tether" },
		}),
	]);
	expect(options("KES")).toEqual([
		{
			registration: "local",
			label: "Example Gateway",
			channel: ["wire", "credit"],
		},
	]);
	expect(options("USD")).toEqual([
		{ registration: "local", label: "Example Gateway", channel: ["credit"] },
		{ registration: "chain", label: "USD Coin", channel: ["card"] },
		{ registration: "chain", label: "Tether", channel: ["wallet"] },
	]);
});

test("two providers can offer the same method in different currencies", () => {
	const options = indexOptions([
		entry("domestic", { card: { ...card, currencies: ["KES"] } }),
		entry("global", { card: { ...card, currencies: ["USD"] } }),
	]);
	expect(options("KES")).toEqual([
		{ registration: "domestic", label: "Card", channel: ["card"] },
	]);
	expect(options("USD")).toEqual([
		{ registration: "global", label: "Card", channel: ["card"] },
	]);
	expect(indexOptions([])("KES")).toEqual([]);
});

test("overlapping channels behind a single picker name both configured channels", () => {
	expect(() =>
		indexOptions([
			entry(
				"shop",
				{ credit: card, debit: { ...card, type: "CARD", currencies: ["USD"] } },
				"provider",
			),
		]),
	).toThrow(/card.*USD.*shop.credit.*shop.debit/);
});

test("network and asset wildcards conflict in either registration order", () => {
	const specific = { ...stablecoin, network: "base", asset: "USDC" };
	const byNetwork = { ...stablecoin, network: "Base" };
	const byAsset = { ...stablecoin, asset: "usdc" };
	for (const [left, right] of [
		[stablecoin, specific],
		[byNetwork, specific],
		[byAsset, specific],
		[byNetwork, byAsset],
		[specific, { ...stablecoin, network: "BASE", asset: "usdc" }],
	] as const) {
		const one = entry("first", { transfer: left });
		const two = entry("second", { coin: right });
		expect(() => indexOptions([one, two])).toThrow(
			/stablecoin.*USD.*first.transfer.*second.coin/,
		);
		expect(() => indexOptions([two, one])).toThrow(
			/stablecoin.*USD.*second.coin.*first.transfer/,
		);
	}
});

test("a wildcard stays within its declared network or asset", () => {
	for (const [left, right] of [
		[
			{ ...stablecoin, network: "base" },
			{ ...stablecoin, network: "solana", asset: "USDC" },
		],
		[
			{ ...stablecoin, asset: "USDT" },
			{ ...stablecoin, asset: "USDC", network: "base" },
		],
	] as const) {
		const options = indexOptions([
			entry("a", { coin: left }),
			entry("b", { coin: right }),
		]);
		expect(options("USD").map((option) => option.registration)).toEqual([
			"a",
			"b",
		]);
	}
});
