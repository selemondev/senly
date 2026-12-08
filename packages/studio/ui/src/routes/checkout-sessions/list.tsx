import { Button } from "@senly/ui/react/button";
import { CopyButton } from "@senly/ui/react/copy-button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ExternalLink, Plus, RefreshCw, ShoppingCart } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import { checkoutSessionStatusSchema } from "../../../../src/lanes/domain/contract";
import type { CheckoutSessionSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import {
	EmptyCell,
	IdCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { FacetFilter } from "../../components/data-table/facet-filter";
import {
	orderParam,
	SORT_ORDER_DEFAULT,
} from "../../components/data-table/search-fields";
import { SortMenu } from "../../components/data-table/sort-menu";
import type { SortState } from "../../components/data-table/sort-menu";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager, listTotal } from "../../components/domain-pager";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatRelativeTime, listTimeTitle } from "../../lib/domain-format";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useCheckoutSessionList,
	useFacetCounts,
	useListTotal,
} from "../../lib/queries";
import { useNow } from "../../lib/use-now";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import "../payment-links/payment-links.css";
import { DomainErrorPanel } from "../customers/errors";
import { itemsText } from "../payment-links/list";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	CHECKOUT_SESSION_STATUS_LABELS,
	CheckoutSessionStatusBadge,
	MODE_LABELS,
} from "./detail";
import { checkoutSessionQueryFromSearch } from "./search";
import type { CheckoutSessionsSearch } from "./search";
import { CheckoutTabs } from "./tabs";
import { CheckoutSessionCreateSheet } from "./write";

const route = getRouteApi("/checkout-sessions/");

const STATUS_OPTIONS = checkoutSessionStatusSchema.options.map((status) => ({
	value: status,
	label: CHECKOUT_SESSION_STATUS_LABELS[status],
}));

export const expiresText = (
	session: Pick<CheckoutSessionSummary, "status" | "pastExpiry" | "expiresAt">,
	now: Date,
): string | null => {
	if (session.status === "COMPLETE") return null;
	const relative = formatRelativeTime(session.expiresAt, now);
	if (session.status !== "EXPIRED" && !session.pastExpiry) {
		return relative.charAt(0).toUpperCase() + relative.slice(1);
	}
	return new Date(session.expiresAt).getTime() > now.getTime()
		? "Expired"
		: `Expired ${relative}`;
};

const sessionColumns = (
	now: Date,
): ReadonlyArray<DomainColumn<CheckoutSessionSummary>> => [
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		required: true,
		cell: (session) => (
			<Link
				to="/checkout-sessions/$id"
				params={{ id: session.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{session.currency === null ? (
					<EmptyCell />
				) : (
					<MoneyCell amount={session.amount} currency={session.currency} />
				)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (session) => <CheckoutSessionStatusBadge status={session.status} />,
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (session) => (
			<CustomerCell
				id={session.customerId}
				name={session.customerName}
				email={session.customerEmail}
			/>
		),
	},
	{
		id: "mode",
		header: "Mode",
		kind: "text",
		priority: 3,
		cell: (session) => MODE_LABELS[session.mode],
	},
	{
		id: "items",
		header: "Items",
		kind: "text",
		priority: 2,
		title: (session) =>
			session.items
				.map((item) =>
					item.quantity > 1
						? `${item.productName} × ${String(item.quantity)}`
						: item.productName,
				)
				.join(", "),
		cell: (session) => <TextCell value={itemsText(session.items)} clip />,
	},
	{
		id: "result",
		header: "Result",
		kind: "id",
		priority: 2,
		cell: (session) =>
			session.subscriptionId === null ? (
				<LinkedRecordCell
					link={{
						to: "/payment-intents/$id",
						params: { id: session.paymentIntentId ?? "" },
					}}
					id={session.paymentIntentId}
				/>
			) : (
				<LinkedRecordCell
					link={{
						to: "/subscriptions/$id",
						params: { id: session.subscriptionId },
					}}
					id={session.subscriptionId}
				/>
			),
	},
	{
		id: "paymentLink",
		header: "Payment link",
		kind: "id",
		priority: 3,
		cell: (session) => (
			<IdCell value={session.paymentLinkId} subject="payment link ID" />
		),
	},
	{
		id: "url",
		header: "URL",
		kind: "id",
		priority: 2,
		cell: (session) =>
			session.linkUrl === null ||
			session.status !== "OPEN" ||
			session.pastExpiry ? (
				<EmptyCell />
			) : (
				<span className="payment-link-url">
					<span
						className="domain-cell__clip"
						translate="no"
						title={session.linkUrl}
					>
						{session.linkUrl}
					</span>
					<CopyButton value={session.linkUrl} subject="checkout link" />
					<Button
						variant="ghost"
						size="icon-xs"
						nativeButton={false}
						aria-label="Open checkout link"
						render={
							<a href={session.linkUrl} target="_blank" rel="noreferrer" />
						}
					>
						<ExternalLink aria-hidden="true" />
					</Button>
				</span>
			),
	},
	{
		id: "expires",
		header: "Expires",
		kind: "date",
		priority: 2,
		title: (session) => listTimeTitle(session.expiresAt),
		cell: (session) => {
			const text = expiresText(session, now);
			if (text === null) return <EmptyCell />;
			return session.pastExpiry ? (
				<StatusBadge tone="warning">{text}</StatusBadge>
			) : (
				text
			);
		},
	},
	{
		id: "completed",
		header: "Completed at",
		kind: "datetime",
		priority: 3,
		cell: (session) => <TimeCell iso={session.completedAt} />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (session) => <TimeCell iso={session.createdAt} />,
	},
	{
		id: "metadata",
		header: "Metadata",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		cell: (session) => (
			<TextCell
				value={
					session.metadata === null ||
					(typeof session.metadata === "object" &&
						Object.keys(session.metadata).length === 0)
						? null
						: JSON.stringify(session.metadata)
				}
				clip
				identifier
			/>
		),
	},
	idColumn((session) => session.id),
];

export const CheckoutSessionsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);
	const now = useNow();
	const columns = useMemo(() => sessionColumns(now), [now]);

	const query = useMemo(() => checkoutSessionQueryFromSearch(search), [search]);
	const list = useCheckoutSessionList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<CheckoutSessionsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"checkout-sessions",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "checkout_sessions",
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create checkout session", run: () => setCreating(true) },
	});
	const customerLabel = useCustomerLabel(search.customer);
	const statusCounts = useFacetCounts(client, "checkout_sessions", "status");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.status.map((status) => CHECKOUT_SESSION_STATUS_LABELS[status]),
			),
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("checkout sessions", filters);
	const total = listTotal(
		useListTotal(client, "checkout_sessions", filtered === null),
		filters.length,
		[{ counts: statusCounts, selected: search.status }],
	);
	const clearFilters = (): void => {
		setSearch({ status: undefined, customer: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<CheckoutTabs view="sessions" />
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create session", READ_ONLY_REASON)
								: "Create session"
						}
						onClick={() => setCreating(true)}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						Create session
					</Button>
				</div>
			</div>

			<DataTableToolbar
				filters={
					<>
						<FacetFilter
							title="Status"
							options={STATUS_OPTIONS}
							counts={statusCounts}
							selected={search.status ?? []}
							onChange={(values) => {
								const parsed = checkoutSessionStatusSchema
									.array()
									.safeParse(values);
								setSearch({
									status:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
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
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh checkout sessions"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={columns}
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
						label="Checkout sessions"
						columns={columns}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(session) => ({
							open: (
								<Link
									to="/checkout-sessions/$id"
									params={{ id: session.id }}
									state={{ from: "list" }}
								/>
							),
							table: "checkout_sessions",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<ShoppingCart />}
									title="No checkout sessions yet"
									body="Checkout sessions appear here as soon as the app, the API or Studio creates them."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<Plus aria-hidden="true" data-icon="inline-start" />
												Create session
											</Button>
										)
									}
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
						total={total}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}

			<CheckoutSessionCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
