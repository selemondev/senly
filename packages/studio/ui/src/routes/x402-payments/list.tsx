import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Bot, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import { x402PaymentStatusSchema } from "../../../../src/lanes/domain/contract";
import type { X402PaymentSummary } from "../../../../src/lanes/domain/contract";
import { IdCell, MoneyCell, TextCell } from "../../components/cells";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { FacetFilter } from "../../components/data-table/facet-filter";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { HttpRoute, StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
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

const STATUS_OPTIONS = x402PaymentStatusSchema.options.map((status) => ({
	value: status,
	label: X402_PAYMENT_STATUS_LABELS[status],
	tone: X402_PAYMENT_STATUS_TONES[status],
}));

export const X402_PAYMENT_COLUMNS: ReadonlyArray<
	DomainColumn<X402PaymentSummary>
> = [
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
				<HttpRoute method={payment.method} url={payment.resourceUrl} />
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
	idColumn((payment) => payment.id),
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
	const shownColumns = useListColumns(
		"x402-payments",
		search.columns,
		(columns) => setSearch({ columns }),
	);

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
			</div>

			<DataTableToolbar
				filters={
					<FacetFilter
						title="Status"
						options={STATUS_OPTIONS}
						selected={search.status === undefined ? [] : [search.status]}
						onChange={(values) => {
							const parsed = x402PaymentStatusSchema.safeParse(
								values.find((value) => value !== search.status) ?? values[0],
							);
							setSearch({
								status: parsed.success ? parsed.data : undefined,
								...firstPage,
							});
						}}
					/>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh x402 payments"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<ViewMenu
							columns={X402_PAYMENT_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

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
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						onColumnsChange={shownColumns.onChange}
						rowActions={(payment) => ({
							open: (
								<Link
									to="/x402-payments/$id"
									params={{ id: payment.id }}
									state={{ from: "list" }}
								/>
							),
							table: "x402_payments",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Bot />}
									title="No x402 payments yet"
									body="Each paid agent call lists its resource, payer, amount and transaction."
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
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
