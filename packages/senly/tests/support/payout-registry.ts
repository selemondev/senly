import {
	createProviderRegistry,
	definePaymentProvider,
	defineProviderError,
	type StartResult,
	type PayoutInput,
	type QueryResult,
	type QueryInput,
} from "@senly/provider";
import { tryNormalizePhoneNumber } from "@senly/provider/daraja/protocol";

import { ProviderRegistry } from "@/core/payments/provider-registry";

export const payoutSecret = "test-only-key-for-the-payout-fixture";
export const bankErrors = defineProviderError("bank", {
	refused: {
		code: "BANK_REFUSED",
		message: "Transfer declined.",
		action: "Contact the bank.",
		match: { payout: ["46"] },
	},
});
export async function payoutRegistry(
	ports: {
		send?(input: PayoutInput): Promise<StartResult>;
		query?(input: QueryInput): Promise<QueryResult>;
		balance?(input: { reference: string }): Promise<StartResult>;
	} = {},
) {
	const bank = definePaymentProvider({
		id: "bank",
		name: "Test bank",
		version: 1,
		errors: bankErrors,
		callbacks: { report: { kind: "event", path: "/report", method: "POST" } },
		methods: {
			bank: { type: "bank", name: "Bank", flow: "HOSTED", currencies: ["KES"] },
		},
		create() {
			return {
				account: "operating",
				callbacks: {
					report: {
						verify: () => false,
						handle() {
							throw new Error("Unexpected callback");
						},
					},
				},
				payoutCurrencies: ["KES"],
				payoutRules: { KES: { step: 100, min: 100, max: 25000000 } },
				normalizeRecipient: tryNormalizePhoneNumber,
				payout: {
					send:
						ports.send ??
						(async () => ({ kind: "refused", providerCode: "46" })),
					query: ports.query ?? (async () => ({ status: "pending" })),
				},
				funding: ports.balance
					? {
							payout: { name: "Withdrawals", maxAgeMs: 900000 },
							refund: { name: "Returns", maxAgeMs: 900000 },
						}
					: undefined,
				refund: {
					async send() {
						throw new Error("Unexpected refund");
					},
					async query() {
						return { status: "pending" };
					},
				},
				maintenance: ports.balance ? { balance: ports.balance } : undefined,
				collect: {
					async send() {
						throw new Error("Unexpected collection");
					},
					async query() {
						return { status: "pending" };
					},
				},
			};
		},
	});
	const configured = await createProviderRegistry({
		providers: { treasury: bank() },
		mode: "test",
		baseURL: "https://merchant.example.com",
	});
	return new ProviderRegistry(null, {}, configured);
}
