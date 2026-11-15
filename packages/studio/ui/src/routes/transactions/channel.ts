import type { TransactionChannel } from "../../../../src/lanes/domain/contract";

export const TRANSACTION_CHANNEL_LABELS: Record<TransactionChannel, string> = {
	stk_push: "STK push",
	paybill: "Paybill (C2B)",
	reversal: "Reversal",
};
