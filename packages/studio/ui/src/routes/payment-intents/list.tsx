import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, X } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import { paymentIntentStatusSchema } from "../../../../src/lanes/domain/contract";
import type { PaymentIntentSummary } from "../../../../src/lanes/domain/contract";
import {
	EmptyCell,
	IdCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import { ColumnsMenu } from "../../components/columns-menu";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { failureTitle } from "../../components/payment-error";
import {
	FailureReasonCell,
	IntentCallbackCell,
} from "../../components/payment-record-cells";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { PAYMENT_INTENT_STATUS_TONES } from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useListTotal, usePaymentIntentList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { PAYMENT_INTENT_STATUS_LABELS } from "./format";
import { paymentIntentQueryFromSearch } from "./search";
import type { PaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/");

const ALL = "__all";

const STATUS_ITEMS: Record<string, string> = {
	[ALL]: ALL_STATUSES_LABEL,
	...PAYMENT_INTENT_STATUS_LABELS,
};

const SourceCell = ({
	intent,
}: {
	intent: PaymentIntentSummary;
}): ReactElement => {
	if (intent.invoiceId !== null) {
		return (
			<LinkedRecordCell
				link={{ to: "/invoices/$id", params: { id: intent.invoiceId } }}
				id={intent.invoiceId}
			/>
		);
	}
	if (intent.subscriptionId !== null) {
		return (
			<LinkedRecordCell
				link={{
					to: "/subscriptions/$id",
					params: { id: intent.subscriptionId },
				}}
				id={intent.subscriptionId}
			/>
		);
	}
	return <span>Direct API call</span>;
};

const INTENT_COLUMNS: ReadonlyArray<DomainColumn<PaymentIntentSummary>> = [
	idColumn((intent) => intent.id),
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		required: true,
		cell: (intent) => (
			<Link
				to="/payment-intents/$id"
				params={{ id: intent.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<MoneyCell amount={intent.amount} currency={intent.currency} />
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (intent) => (
			<StatusBadge
				tone={PAYMENT_INTENT_STATUS_TONES[intent.status]}
				title={
					intent.status === "FAILED"
						? failureTitle(intent.failureCode, intent.failureMessage)
						: undefined
				}
			>
				{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
			</StatusBadge>
		),
	},
	{
		id: "reconciliation",
		header: "Reconciliation",
		kind: "status",
		priority: 2,
		cell: (intent) =>
			intent.needsReconciliation ? (
				<StatusBadge tone="warning">Needs review</StatusBadge>
			) : (
				<EmptyCell />
			),
	},
	{
		id: "failureReason",
		header: "Failure reason",
		kind: "text",
		priority: 2,
		cell: (intent) => (
			<FailureReasonCell
				providerCode={intent.providerCode}
				message={intent.failureMessage}
				code={intent.failureCode}
			/>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (intent) => (
			<CustomerCell id={intent.customerId} name={intent.customerName} />
		),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 3,
		cell: (intent) => <TextCell value={intent.phoneNumber} identifier />,
	},
	{
		id: "callback",
		header: "Callback",
		kind: "status",
		priority: 3,
		cell: (intent) => (
			<IntentCallbackCell
				state={intent.callback}
				paymentIntentId={intent.id}
				processing={intent.status === "PROCESSING"}
			/>
		),
	},
	{
		id: "receipt",
		header: "Receipt",
		kind: "id",
		priority: 3,
		cell: (intent) => <IdCell value={intent.receiptNumber} subject="receipt" />,
	},
	{
		id: "source",
		header: "Source",
		kind: "text",
		priority: 3,
		cell: (intent) => <SourceCell intent={intent} />,
	},
	{
		id: "description",
		header: "Description",
		kind: "text",
		priority: 3,
		cell: (intent) => <TextCell value={intent.description} clip />,
	},
	{
		id: "checkoutRequestId",
		header: "Checkout request ID",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (intent) => (
			<IdCell value={intent.checkoutRequestId} subject="checkout request ID" />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (intent) => <TimeCell iso={intent.createdAt} />,
	},
];

export const PaymentIntentsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => paymentIntentQueryFromSearch(search), [search]);
	const list = usePaymentIntentList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const customerLabel = useCustomerLabel(search.customer);

	const setSearch = (patch: Partial<PaymentIntentsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "payment_intents",
		hasRows: list.error === null && rows.length > 0,
	});

	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: PAYMENT_INTENT_STATUS_LABELS[search.status],
		});
	}
	if (search.reconciliation === true) {
		filters.push({
			kind: "value",
			label: "reconciliation",
			value: "needed",
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("payment intents", filters);
	const total = useListTotal(client, "payment_intents", filtered === null);
	const clearFilters = (): void =>
		setSearch({
			status: undefined,
			customer: undefined,
			reconciliation: undefined,
			...firstPage,
		});

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Payment intents</h1>
				</div>

				<div className="domain-list__tools">
					<div className="domain-list__group">
						<Select
							items={STATUS_ITEMS}
							value={search.status ?? ALL}
							onValueChange={(next: unknown) => {
								const value = String(next);
								setSearch({
									status:
										value === ALL
											? undefined
											: paymentIntentStatusSchema.parse(value),
									...firstPage,
								});
							}}
						>
							<SelectTrigger
								className="domain-filter"
								aria-label={STATUS_FILTER_LABEL}
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL}>{ALL_STATUSES_LABEL}</SelectItem>
								{paymentIntentStatusSchema.options.map((status) => (
									<SelectItem key={status} value={status}>
										{PAYMENT_INTENT_STATUS_LABELS[status]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							variant={search.reconciliation === true ? "secondary" : "outline"}
							aria-pressed={search.reconciliation === true}
							onClick={() =>
								setSearch({
									reconciliation:
										search.reconciliation === true ? undefined : true,
									...firstPage,
								})
							}
						>
							Needs reconciliation
						</Button>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh payment intents"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={INTENT_COLUMNS}
						value={search.columns}
						onChange={(columns) => setSearch({ columns })}
					/>
				</div>
			</div>

			{search.customer === undefined ? null : (
				<div className="domain-chip-group domain-chip-group--filter">
					<Badge
						variant="outline"
						className="domain-chip"
						title={search.customer}
					>
						<span className="domain-chip__value domain-chip__value--name">
							customer <span translate="no">{customerLabel}</span>
						</span>
					</Badge>
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label="Clear customer filter"
						onClick={() => setSearch({ customer: undefined, ...firstPage })}
					>
						<X aria-hidden="true" />
					</Button>
				</div>
			)}

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Payment intents"
						columns={INTENT_COLUMNS}
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No payment intents yet"
									body="Payment intents appear here as the app creates them."
								/>
							) : (
								<DomainEmpty
									title={filtered.title}
									body={filtered.body}
									action={
										<Button variant="outline" size="sm" onClick={clearFilters}>
											{filtered.action}
										</Button>
									}
								/>
							)
						}
					/>
					<DomainPager
						pager={pager}
						limit={search.limit}
						noun="Payment intents"
						total={total}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
