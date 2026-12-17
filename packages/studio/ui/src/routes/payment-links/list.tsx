import { Button } from "@senly/ui/react/button";
import { useCopy } from "@senly/ui/react/copy-button";
import { getRouteApi } from "@tanstack/react-router";
import { RefreshCw, ShoppingCart } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import type { PaymentLinkListRow } from "../../../../src/lanes/domain/contract";
import { EmptyCell, MoneyCell, TextCell } from "../../components/cells";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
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
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useListTotal, usePaymentLinkList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { ActiveFacet } from "../active-facet";
import { MODE_LABELS } from "../checkout-sessions/detail";
import { CheckoutTabs } from "../checkout-sessions/tabs";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { paymentLinkQueryFromSearch } from "./search";
import type { PaymentLinksSearch } from "./search";

import "../domain.css";

const route = getRouteApi("/payment-links");

export const itemsText = (
	lineItems: ReadonlyArray<{ productName: string; quantity: number }>,
): string | null => {
	const [first] = lineItems;
	if (first === undefined) return null;
	const name =
		first.quantity > 1
			? `${first.productName} × ${String(first.quantity)}`
			: first.productName;
	return lineItems.length === 1 ? name : `${name} +${lineItems.length - 1}`;
};

const COUNT = new Intl.NumberFormat("en-US");

const LINK_COLUMNS: ReadonlyArray<DomainColumn<PaymentLinkListRow>> = [
	{
		id: "url",
		header: "URL",
		kind: "id",
		priority: 1,
		required: true,
		cell: (link) => <TextCell value={link.url} identifier clip />,
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (link) => (
			<StatusBadge tone={link.active ? "positive" : "neutral"}>
				{link.active ? "Active" : "Inactive"}
			</StatusBadge>
		),
	},
	{
		id: "items",
		header: "Items",
		kind: "text",
		priority: 1,
		title: (link) =>
			link.lineItems
				.map((line) =>
					line.quantity > 1
						? `${line.productName} × ${String(line.quantity)}`
						: line.productName,
				)
				.join(", "),
		cell: (link) => <TextCell value={itemsText(link.lineItems)} clip />,
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (link) =>
			link.currency === null ? (
				<EmptyCell />
			) : (
				<MoneyCell amount={link.amount} currency={link.currency} />
			),
	},
	{
		id: "mode",
		header: "Mode",
		kind: "text",
		priority: 3,
		cell: (link) => MODE_LABELS[link.mode],
	},
	{
		id: "sessions",
		header: "Sessions",
		kind: "count",
		priority: 2,
		title: () =>
			"Checkout sessions opened from this link, and how many completed",
		cell: (link) =>
			link.sessionCount === 0
				? "0"
				: `${COUNT.format(link.sessionCount)} · ${COUNT.format(link.completedSessionCount)} completed`,
	},
	{
		id: "promotion-codes",
		header: "Allows promo codes",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		cell: (link) => (link.allowPromotionCodes ? "Yes" : "No"),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		sortable: true,
		cell: (link) => <TimeCell iso={link.createdAt} />,
	},
	{ ...idColumn((link) => link.id), hiddenByDefault: true },
];

export const PaymentLinksListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const query = useMemo(() => paymentLinkQueryFromSearch(search), [search]);
	const list = usePaymentLinkList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const copy = useCopy();

	const setSearch = (patch: Partial<PaymentLinksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"payment-links",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] =
		search.active === undefined
			? []
			: [
					{
						kind: "value",
						label: "status",
						value: search.active ? "Active" : "Inactive",
					},
				];
	const filtered = emptyFilterCopy("payment links", filters);
	const total = useListTotal(client, "payment_links", filtered === null);
	const clearFilters = (): void => {
		setSearch({ active: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<CheckoutTabs view="links" />
				</div>
			</div>

			<DataTableToolbar
				filters={
					<ActiveFacet
						value={search.active}
						inactiveLabel="Inactive"
						onChange={(active) => setSearch({ active, ...firstPage })}
					/>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh payment links"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={LINK_COLUMNS}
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
						label="Payment links"
						columns={LINK_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(link) => ({
							open: <a href={link.url} target="_blank" rel="noreferrer" />,
							table: "payment_links",
							items: [
								{
									id: "copy-url",
									label: "Copy link URL",
									onSelect: () =>
										copy({ text: link.url, subject: "payment link URL" }),
								},
							],
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<ShoppingCart />}
									title="No payment links yet"
									body="Payment links appear here once the app or the API creates them."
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
						total={filtered === null ? total : undefined}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
