import { type Currency, definePaymentMethod } from "../index";
import { isText } from "../validation";

const card = ["USD", "NGN", "GBP", "EUR", "CAD", "AUD"] as const;
const mobile = [
	"GHS",
	"KES",
	"TZS",
	"UGX",
	"XAF",
	"XOF",
	"RWF",
	"MWK",
	"ZMW",
] as const;

export const currencies = [...card, ...mobile] as const;

export const methods = {
	card: definePaymentMethod({
		name: "Card",
		type: "card",
		refundable: true,
		flow: "HOSTED",
		currencies: card,
		minimumAmount: { USD: 100, NGN: 10_000 },
	}),
	bank_transfer: definePaymentMethod({
		name: "Bank transfer",
		type: "bank_transfer",
		refundable: false,
		flow: "HOSTED",
		currencies: ["NGN"],
		minimumAmount: { NGN: 10_000 },
	}),
	opay: definePaymentMethod({
		name: "OPay",
		type: "opay",
		refundable: false,
		flow: "HOSTED",
		currencies: ["NGN"],
		minimumAmount: { NGN: 20_000 },
	}),
	mobile_money: definePaymentMethod({
		name: "Mobile money",
		type: "mobile_money",
		refundable: true,
		flow: "HOSTED",
		currencies: mobile,
	}),
};

export type Channel = keyof typeof methods;
export function isChannel(value: unknown): value is Channel {
	return isText(value) && Object.hasOwn(methods, value);
}

export function corridor(channel: Channel, currency: Currency) {
	switch (channel) {
		case "card":
			return currency === "NGN" ? "NGN_CARD" : "USD_CARD";
		case "mobile_money":
			return `MOMO_${currency}` as const;
		case "bank_transfer":
			return "NGN_BANK_TRANSFER";
		case "opay":
			return "NGN_OPAY";
	}
}

const channels = Object.keys(methods).filter(isChannel);

export function channelFor(method: string, currency: Currency) {
	for (const channel of channels) {
		const supported: readonly Currency[] = methods[channel].currencies;
		if (!supported.includes(currency)) continue;
		if (
			method === corridor(channel, currency) ||
			method === channel.toUpperCase()
		)
			return channel;
	}
	return undefined;
}
