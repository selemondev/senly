import type { PaymentProvider } from "@/core/payments/provider-registry";

type ProviderBase = Pick<
	PaymentProvider,
	"id" | "displayName" | "accountId" | "clearingAccount" | "amounts"
>;

export const testProviderBase = (id: string): ProviderBase => ({
	id,
	displayName: id,
	accountId: "test",
	clearingAccount: `${id}_CLEARING`,
	amounts: {
		unit: 1,
		assertChargeable: () => {},
		assertRefundable: () => {},
	},
});
