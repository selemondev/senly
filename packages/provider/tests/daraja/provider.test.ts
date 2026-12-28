import { test, expect } from "vitest";

import { daraja } from "../../src/daraja";

test("Daraja uses one registered error catalog for all four operations", () => {
	const provider = daraja();
	expect(provider.errorFor("collect", " 1032 ")?.providerCode).toBe("1032");
	expect(provider.errorFor("refund", 1032)?.providerCode).toBeUndefined();
	expect(
		provider.errorFor("collect", "unmapped")?.providerCode,
	).toBeUndefined();
	expect(provider.errorFor("collect", 1032)).toMatchObject({
		providerId: "daraja",
		code: "transaction_cancelled",
		statusCode: 402,
		customerMessage:
			"The payment was cancelled on the phone. Start the payment again to pay.",
	});
	expect(provider.errorFor("collect", " 1037 ")?.code).toBe(
		"customer_unreachable",
	);
	expect(provider.errorFor("collect", "400.008.01")?.code).toBe(
		"invalid_credentials",
	);
	expect(provider.errorFor("collect", "2001")?.code).toBe("invalid_pin");
	expect(provider.errorFor("refund", "2001")?.code).toBe("initiator_rejected");
	expect(provider.errorFor("payout", "2001")?.code).toBe(
		"payout_initiator_rejected",
	);
	expect(provider.errorFor("balance", "2001")?.code).toBe(
		"account_balance_initiator_rejected",
	);
	expect(provider.errorFor("refund", 1032)?.code).toBe("unknown_error");
});
