import type { TransactionChannel } from "../../../../src/lanes/domain/contract";

export const TRANSACTION_CHANNEL_LABELS: Record<TransactionChannel, string> = {
	push_prompt: "Push prompt",
	payer_transfer: "Payer transfer",
	reversal: "Reversal",
};
