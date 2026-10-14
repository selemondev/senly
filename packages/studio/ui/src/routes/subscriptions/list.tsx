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

import { subscriptionStatusSchema } from "../../../../src/lanes/domain/contract";
import type {
	SubscriptionStatus,
	SubscriptionSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useSubscriptionList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { useListHotkeys } from "../use-list-hotkeys";
import { cancelsAtPeriodEnd } from "./actions";
import { SubscriptionStatusBadge } from "./detail";
import {
	formatPlanAmount,
	periodEnd,
	planAmountTitle,
	SUBSCRIPTION_STATUS_LABELS,
} from "./format";
import { subscriptionQueryFromSearch } from "./search";
import type { SubscriptionsSearch } from "./search";

const route = getRouteApi("/subscriptions/");

const STATUS_ITEMS: Record<"all" | SubscriptionStatus, string> = {
	all: ALL_STATUSES_LABEL,
	...SUBSCRIPTION_STATUS_LABELS,
};

const hasFixedAmount = (plan: SubscriptionSummary["plan"]): boolean =>
	plan !== null &&
	!plan.usageOnly &&
	plan.amount !== null &&
	plan.amount !== undefined;

/** Amount holds money only; a usage-based or tiered plan shows a dash and names its model on hover. */
const planAmountHint = (
	plan: SubscriptionSummary["plan"],
): string | undefined => {
	if (plan === null) return undefined;
	if (plan.usageOnly) return "Usage-based";
	if (!hasFixedAmount(plan)) return "Tiered";
	return planAmountTitle(plan);
};

const SUBSCRIPTION_COLUMNS: ReadonlyArray<DomainColumn<SubscriptionSummary>> = [
	idColumn((row) => row.id),
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		title: (row) => row.plan?.productName,
		cell: (row) => (
			<Link
				to="/subscriptions/$id"
				params={{ id: row.id }}
				state={{ from: "list" }}
				className="domain-rows__link domain-cell__clip"
			>
				{row.plan === null ? (
					<span className="domain-cell--muted">No product</span>
				) : (
					row.plan.productName
				)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => (
			<StatusCell>
				<SubscriptionStatusBadge status={row.status} />
			</StatusCell>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (row) => <CustomerCell id={row.customerId} name={row.customerName} />,
	},
	{
		id: "collection",
		header: "Collection",
		kind: "text",
		priority: 3,
		cell: (row) => COLLECTION_METHOD_LABELS[row.collectionMethod],
	},
	{
		id: "periodEnd",
		header: "Period end",
		kind: "date",
		priority: 3,
		cell: (row) => {
			const end = periodEnd(row);
			return end === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<TimeCell iso={end.at} format="date" />
			);
		},
	},
	{
		id: "cancels",
		header: "Cancels",
		kind: "date",
		priority: 3,
		cell: (row) =>
			cancelsAtPeriodEnd(row) && row.currentPeriodEnd !== null ? (
				<TimeCell iso={row.currentPeriodEnd} format="date" />
			) : (
				<span className="domain-cell__empty">—</span>
			),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 2,
		title: (row) => planAmountHint(row.plan),
		cell: (row) =>
			hasFixedAmount(row.plan) ? (
				formatPlanAmount(row.plan)
			) : (
				<span className="domain-cell__empty">—</span>
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];

export const SubscriptionsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => subscriptionQueryFromSearch(search), [search]);
	const list = useSubscriptionList(client, query);

	const setSearch = (patch: Partial<SubscriptionsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "subscriptions",
		hasRows: list.error === null && rows.length > 0,
	});
	const customerLabel = useCustomerLabel(search.customer);
	const filters: ListFilter[] = [
		...(search.status === undefined
			? []
			: [
					{
						kind: "value" as const,
						label: "status",
						value: SUBSCRIPTION_STATUS_LABELS[search.status],
					},
				]),
		...(customerLabel === null
			? []
			: [{ kind: "value" as const, label: "customer", value: customerLabel }]),
	];
	const filtered = emptyFilterCopy("subscriptions", filters);
	const clearFilters = (): void => {
		setSearch({ status: undefined, customer: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Subscriptions</h1>
				</div>

				<div className="domain-list__tools">
					<Select
						items={STATUS_ITEMS}
						value={search.status ?? "all"}
						onValueChange={(next: unknown) => {
							const parsed = subscriptionStatusSchema.safeParse(next);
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
							<SelectItem value="all">{ALL_STATUSES_LABEL}</SelectItem>
							{subscriptionStatusSchema.options.map((option) => (
								<SelectItem key={option} value={option}>
									{SUBSCRIPTION_STATUS_LABELS[option]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<CustomerSelect
							name="customer"
							label="Filter by customer"
							placeholder="Filter by customer"
							className="invoice-customer-filter"
							value={search.customer ?? null}
							invalid={false}
							disabled={false}
							onValueChange={(customer) =>
								setSearch({ customer: customer ?? undefined, ...firstPage })
							}
						/>
						{search.customer === undefined ? null : (
							<Button
								variant="ghost"
								size="icon"
								aria-label="Clear customer filter"
								onClick={() => setSearch({ customer: undefined, ...firstPage })}
							>
								<X size={14} aria-hidden="true" />
							</Button>
						)}
						<Button
							variant="ghost"
							size="icon"
							className="domain-list__refresh"
							aria-label="Refresh"
							data-busy={list.isFetching}
							onClick={() => {
								void list.refetch();
							}}
						>
							<RefreshCw size={14} aria-hidden="true" />
						</Button>
					</div>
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
						label="Subscriptions"
						columns={SUBSCRIPTION_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No subscriptions yet"
									body="Subscriptions appear here as soon as the app or the API creates them."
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
						noun="Subscriptions"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
