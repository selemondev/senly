import { isDeepStrictEqual } from "node:util";

import type {
	OutboundPort,
	PayoutInput,
	PayoutPort,
	RefundInput,
	RefundPort,
} from "@senlys/provider";

import { createDemo } from "./demo-provider";

function oneTransfer<T extends RefundInput | PayoutInput>(
	expected: T,
	transactionId: string,
): OutboundPort<T> {
	let paidAt: Date | undefined;
	const providerReference = "sandbox-" + expected.reference;
	return {
		async send(input, signal) {
			signal.throwIfAborted();
			if (!isDeepStrictEqual(input, expected))
				return { type: "refused", providerCode: "unexpected_request" };
			paidAt ??= new Date();
			return { type: "started", providerReference };
		},
		async query(input, signal) {
			signal.throwIfAborted();
			if (
				!paidAt ||
				input.reference !== expected.reference ||
				(input.providerReference !== null &&
					input.providerReference !== providerReference)
			)
				return { status: "not_found" };
			return {
				status: "succeeded",
				reference: expected.reference,
				money: expected.money,
				destination: expected.destination,
				originalTransactionId:
					"originalTransactionId" in expected
						? expected.originalTransactionId
						: undefined,
				account: "shop_test",
				providerReference,
				transactionId,
				occurredAt: paidAt,
			};
		},
	};
}

const refund: RefundPort = oneTransfer<RefundInput>(
	{
		reference: "refund-42",
		idempotencyKey: "refund-42",
		originalTransactionId: "txn-42",
		money: { amount: 50000, currency: "KES" },
	},
	"refund-txn-42",
);

const payout: PayoutPort = {
	currencies: ["KES"],
	rules: { KES: { min: 100, max: 100000, step: 100 } },
	...oneTransfer<PayoutInput>(
		{
			reference: "payout-7",
			idempotencyKey: "payout-7",
			destination: "+254700000007",
			money: { amount: 25000, currency: "KES" },
		},
		"payout-txn-7",
	),
};

export const { demo } = createDemo({ refund, payout });
