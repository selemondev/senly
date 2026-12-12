import type { CheckoutTransport } from "../../src/checkout-client";
import type { CreateCheckoutClientInput } from "../../src/checkout-client-store";

export const invoiceCheckoutContract = {
	balances: { KES: 150_000, USD: 2_500 },
	balanceLines: ["KES 1,500.00", "USD 25.00"],
	methodId: "pm_1",
	async approve() {
		return { nextAction: { type: "approve_on_phone" as const } };
	},
	client(pay: CheckoutTransport["pay"]): CreateCheckoutClientInput {
		return {
			initialPaymentOptions: {
				currency: "KES",
				options: [
					{
						type: "mobile_money",
						currency: "KES",
						networks: [{ id: "mpesa", name: "M-Pesa" }],
					},
				],
			},
			transport: {
				paymentOptions: async () => ({ currency: "KES", options: [] }),
				switchCurrency: async () => {},
				pay,
				attempt: async () => null,
				reportTransaction: async () => {},
			},
		};
	},
};
