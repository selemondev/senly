import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { LinkedRecordCell, MoneyCell, TextCell } from "../../components/cells";
import { failureTitle } from "../../components/payment-error";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { TimeCell } from "../../components/time-cell";
import {
	refundReasonLabel,
	refundReviewLabel,
	TRANSACTION_STATUS_LABELS,
	TRANSACTION_TYPE_LABELS,
} from "../../lib/domain-labels";
import { RefundStatusBadge } from "../refunds/state";

type RefundRow = RelatedRow<"payment-intents.refunds">;

const REFUND_COLUMNS: RelatedColumn<RefundRow>[] = [
	{
		id: "refund",
		header: "Refund",
		kind: "id",
		priority: 1,
		required: true,
		cell: (refund) => (
			<LinkedRecordCell
				link={{ to: "/refunds/$id", params: { id: refund.id } }}
				id={refund.id}
			/>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (refund) => (
			<RefundStatusBadge
				refund={refund}
				title={failureTitle(
					refund.error?.code ?? null,
					refund.error?.message ?? null,
				)}
			/>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (refund) => (
			<MoneyCell amount={refund.amount} currency={refund.currency} outgoing />
		),
	},
	{
		id: "reason",
		header: "Reason",
		kind: "text",
		priority: 2,
		cell: (refund) => (
			<TextCell
				value={refund.reason === null ? null : refundReasonLabel(refund.reason)}
			/>
		),
	},
	{
		id: "review",
		header: "Review",
		kind: "text",
		priority: 2,
		hiddenByDefault: true,
		cell: (refund) => (
			<TextCell
				clip
				value={
					refund.review === null
						? null
						: refundReviewLabel(refund.review.reason)
				}
			/>
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (refund) => <TimeCell iso={refund.createdAt} />,
	},
];

export const REFUND_TABLE_COLUMNS = withIdColumn(
	withSortKeys(REFUND_COLUMNS, {
		status: "status",
		amount: "amount",
		created: "created",
	}),
	(refund) => refund.id,
);

export const TRANSACTION_FILTER_LABELS = {
	status: TRANSACTION_STATUS_LABELS,
	type: TRANSACTION_TYPE_LABELS,
};
