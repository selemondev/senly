import { type Currency, definePaymentMethod } from "../index";

const mobile = ["GHS", "UGX", "RWF", "TZS"] as const;
export const currencies = [
	"NGN",
	"USD",
	"EUR",
	"GBP",
	"KES",
	"ZAR",
	"MWK",
	"EGP",
	"XAF",
	"XOF",
	...mobile,
] as const;

export const methods = {
	card: definePaymentMethod({
		name: "Card",
		type: "card",
		flow: "HOSTED",
		currencies,
	}),
	bank_transfer: definePaymentMethod({
		name: "Bank transfer",
		type: "bank_transfer",
		flow: "HOSTED",
		currencies: ["NGN"],
	}),
	ussd: definePaymentMethod({
		name: "USSD",
		type: "ussd",
		flow: "HOSTED",
		currencies: ["NGN"],
	}),
	mpesa: definePaymentMethod({
		name: "M-PESA",
		type: "mobile_money",
		flow: "HOSTED",
		currencies: ["KES"],
		amountStep: { KES: 100 },
	}),
	mobile_money: definePaymentMethod({
		name: "Mobile money",
		type: "mobile_money",
		flow: "HOSTED",
		currencies: mobile,
	}),
};

export type Channel = keyof typeof methods;

const networks = new Map<Currency, readonly [string, string]>([
	["GHS", ["mobilemoneyghana", "mobilemoneygh"]],
	["UGX", ["mobilemoneyuganda", "mobilemoneyug"]],
	["RWF", ["mobilemoneyrwanda", "mobilemoneyrw"]],
	["TZS", ["mobilemoneytanzania", "mobilemoneytz"]],
]);

export function paymentOption(channel: Channel, currency: Currency) {
	switch (channel) {
		case "bank_transfer":
			return "banktransfer";
		case "mobile_money":
			return networks.get(currency)?.[0];
		default:
			return channel;
	}
}

export function channelFor(method: string, currency: Currency) {
	switch (method) {
		case "card":
			return "card";
		case "bank_transfer":
		case "banktransfer":
			return currency === "NGN" ? "bank_transfer" : undefined;
		case "ussd":
			return currency === "NGN" ? "ussd" : undefined;
		case "mpesa":
			return currency === "KES" ? "mpesa" : undefined;
		default:
			return networks.get(currency)?.includes(method)
				? "mobile_money"
				: undefined;
	}
}
