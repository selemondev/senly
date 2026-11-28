import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import { x402PaymentStatusSchema } from "../../../../src/lanes/domain/contract";
import type { X402PaymentSummary } from "../../../../src/lanes/domain/contract";
import { IdCell, MoneyCell, TextCell } from "../../components/cells";
import { ColumnsMenu } from "../../components/columns-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useX402PaymentList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	X402_PAYMENT_STATUS_LABELS,
	X402_PAYMENT_STATUS_TONES,
	x402PaymentQueryFromSearch,
} from "./format";
import type { X402PaymentsSearch } from "./format";

import "../domain.css";

const route = getRouteApi("/x402-payments/");

const ALL = "__all";

const STATUS_ITEMS = {
	[ALL]: ALL_STATUSES_LABEL,
	...X402_PAYMENT_STATUS_LABELS,
};

export const X402_PAYMENT_COLUMNS: ReadonlyArray<
	DomainColumn<X402PaymentSummary>
> = [
	idColumn((payment) => payment.id),
	{
		id: "resource",
		header: "Resource",
		kind: "text",
		priority: 1,
		required: true,
		title: (payment) => `${payment.method} ${payment.resourceUrl}`,
		cell: (payment) => (
			<Link
				to="/x402-payments/$id"
				params={{ id: payment.id }}
				state={{ from: "list" }}
				className="domain-rows__link domain-cell__clip"
				translate="no"
			>
				{payment.method} {payment.resourceUrl}
			</Link>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (payment) => (
			<MoneyCell amount={payment.amount} currency={payment.currency} />
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (payment) => (
			<StatusBadge tone={X402_PAYMENT_STATUS_TONES[payment.status]}>
				{X402_PAYMENT_STATUS_LABELS[payment.status]}
			</StatusBadge>
		),
	},
	{
		id: "payer",
		header: "Payer",
		kind: "text",
		priority: 2,
		cell: (payment) => <TextCell value={payment.payer} identifier />,
	},
	{
		id: "transaction",
		header: "Transaction",
		kind: "text",
		priority: 2,
		title: (payment) => payment.transaction ?? undefined,
		cell: (payment) =>
			payment.transaction === null ? (
				<TextCell value={null} />
			) : payment.transactionUrl === null ? (
				<TextCell value={payment.transaction} clip identifier />
			) : (
				<a
					className="domain-field__link domain-cell__clip"
					href={payment.transactionUrl}
					target="_blank"
					rel="noreferrer"
					translate="no"
				>
					{payment.transaction}
				</a>
			),
	},
	{
		id: "network",
		header: "Network",
		kind: "text",
		priority: 3,
		cell: (payment) => <TextCell value={payment.networkName} />,
	},
	{
		id: "agent",
		header: "Agent identity",
		kind: "id",
		priority: 3,
		cell: (payment) => (
			<IdCell value={payment.agentIdentityId} subject="agent identity ID" />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (payment) => <TimeCell iso={payment.createdAt} />,
	},
];

export const X402PaymentsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => x402PaymentQueryFromSearch(search), [search]);
	const list = useX402PaymentList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<X402PaymentsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "x402 payments",
		hasRows: list.error === null && rows.length > 0,
	});

	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: X402_PAYMENT_STATUS_LABELS[search.status],
		});
	}
	const filtered = emptyFilterCopy("x402 payments", filters);
	const clearFilters = (): void => {
		setSearch({ status: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">x402 payments</h1>
				</div>

				<div className="domain-list__tools">
					<Select
						items={STATUS_ITEMS}
						value={search.status ?? ALL}
						onValueChange={(next: unknown) => {
							const parsed = x402PaymentStatusSchema.safeParse(next);
							setSearch({
								status: parsed.success ? parsed.data : undefined,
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
							{x402PaymentStatusSchema.options.map((status) => (
								<SelectItem key={status} value={status}>
									{X402_PAYMENT_STATUS_LABELS[status]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Button
						variant={search.status === "UNDELIVERED" ? "secondary" : "outline"}
						size="sm"
						aria-pressed={search.status === "UNDELIVERED"}
						onClick={() =>
							setSearch({
								status:
									search.status === "UNDELIVERED" ? undefined : "UNDELIVERED",
								...firstPage,
							})
						}
					>
						Paid, not delivered
					</Button>
					<Button
						variant="ghost"
						size="icon"
						aria-label="Refresh x402 payments"
						pending={refreshing}
						onClick={refresh}
					>
						<RefreshCw aria-hidden="true" />
					</Button>
					<ColumnsMenu
						columns={X402_PAYMENT_COLUMNS}
						value={search.columns}
						onChange={(columns) => setSearch({ columns })}
					/>
				</div>
			</div>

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
						label="x402 payments"
						columns={X402_PAYMENT_COLUMNS}
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No x402 payments yet"
									body="Each call an agent pays for through senly.x402.protect appears here with its resource, payer, amount and transaction."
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
						noun="x402 payments"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
