import type {
	TransactionChannel,
	TransactionSummary,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { providerLabel } from "../../lib/domain-labels";

export const TRANSACTION_CHANNEL_LABELS: Record<TransactionChannel, string> = {
	hosted: "Hosted checkout",
	popup: "Popup checkout",
	push_prompt: "Push prompt",
	payer_transfer: "Payer transfer",
	unsolicited: "Unsolicited payment",
	reversal: "Reversal",
};

export const TRANSACTION_FLOW_COLUMNS: ReadonlyArray<
	DomainColumn<TransactionSummary>
> = [
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 2,
		cell: (txn) => providerLabel(txn.provider),
	},
	{
		id: "channel",
		header: "Flow",
		kind: "text",
		priority: 2,
		cell: (txn) =>
			txn.channel === null ? "—" : TRANSACTION_CHANNEL_LABELS[txn.channel],
	},
];
