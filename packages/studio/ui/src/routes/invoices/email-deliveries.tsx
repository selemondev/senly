import { Button } from "@senly/ui/react/button";
import { RefreshCw } from "lucide-react";
import type { ReactElement } from "react";

import type { InvoiceEmailDelivery } from "../../../../src/lanes/domain/contract";
import { IdCell } from "../../components/cells";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import type { StatusTone } from "../../lib/domain-format";
import { useInvoiceEmailDeliveries } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

const EMAIL_LABELS = new Map([
	["invoice.finalized", "Invoice"],
	["invoice.reminder", "Payment reminder"],
	["invoice.paid", "Payment receipt"],
	["invoice.payment_failed", "Failed payment"],
	["invoice.payment_retry_upcoming", "Payment retry reminder"],
	["subscription.unpaid", "Unpaid subscription"],
]);

const DELIVERY_STATUS = {
	queued: ["Queued", "info"],
	processing: ["Processing", "info"],
	accepted: ["Accepted", "info"],
	failed: ["Failed", "negative"],
	delivered: ["Delivered", "positive"],
	delayed: ["Delayed", "warning"],
	bounced: ["Bounced", "negative"],
	complaint: ["Complaint", "negative"],
	rejected: ["Rejected", "negative"],
	unavailable: ["Unavailable", "warning"],
} satisfies Record<InvoiceEmailDelivery["status"], [string, StatusTone]>;

const COLUMNS: ReadonlyArray<DomainColumn<InvoiceEmailDelivery>> = [
	{
		id: "type",
		header: "Email",
		kind: "text",
		priority: 1,
		cell: (row) => (
			<div className="invoice-email">
				{EMAIL_LABELS.get(row.type) ?? row.type}
				{row.detail ? (
					<div className="invoice-email__detail">{row.detail}</div>
				) : null}
			</div>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => {
			const [label, tone] = DELIVERY_STATUS[row.status];
			return <StatusBadge tone={tone}>{label}</StatusBadge>;
		},
	},
	{
		id: "submitted",
		header: "Submitted",
		kind: "datetime",
		priority: 2,
		cell: (row) => (
			<StreamTimeCell iso={new Date(row.submittedAt * 1000).toISOString()} />
		),
	},
	{
		id: "deliveryAt",
		header: "Delivery update",
		kind: "datetime",
		priority: 3,
		cell: (row) => (
			<StreamTimeCell
				iso={
					row.deliveryAt === null
						? null
						: new Date(row.deliveryAt * 1000).toISOString()
				}
			/>
		),
	},
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 2,
		cell: (row) => (row.provider === "sendy" ? "Sendy" : row.provider),
	},
	{
		id: "id",
		header: "Job ID",
		kind: "id",
		priority: 3,
		cell: (row) => <IdCell value={row.id} subject="email job ID" />,
	},
];

export const InvoiceEmailDeliveries = ({
	invoiceId,
}: {
	invoiceId: string;
}): ReactElement | null => {
	const client = useDomainClient();
	const query = useInvoiceEmailDeliveries(client, invoiceId);
	if (query.data === null) return null;
	const rows = query.data ?? [];
	const empty = query.isPending
		? "Loading email deliveries…"
		: query.isError
			? "Email delivery status is unavailable."
			: "No recent emails for this invoice.";
	const warning =
		rows.length > 0 && query.isError
			? "Could not refresh email deliveries. Showing the last known status."
			: null;

	return (
		<RelatedCard
			title="Recent email deliveries"
			rows={rows}
			columns={COLUMNS}
			empty={empty}
			summary={warning}
			busy={query.isFetching}
			actions={
				<Button
					variant="ghost"
					size="icon"
					aria-label="Refresh email deliveries"
					pending={query.isFetching}
					onClick={() => void query.refetch()}
				>
					<RefreshCw aria-hidden="true" />
				</Button>
			}
			footer={
				<span role="status" className="studio-visually-hidden">
					{query.isFetching
						? "Loading email deliveries…"
						: (warning ?? (rows.length ? "Email deliveries updated." : empty))}
				</span>
			}
		/>
	);
};
