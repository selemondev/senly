import { Button } from "@senly/ui/button";
import { CopyButton } from "@senly/ui/copy-button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi } from "@tanstack/react-router";
import { ExternalLink, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import type {
	PaymentLinkListRow,
	PaymentLinkSummary,
} from "../../../../src/lanes/domain/contract";
import { EmptyCell, MoneyCell, TextCell } from "../../components/cells";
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
import { useListTotal, usePaymentLinkList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { MODE_LABELS } from "../checkout-sessions/detail";
import { CheckoutTabs } from "../checkout-sessions/tabs";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { paymentLinkQueryFromSearch } from "./search";
import type { PaymentLinksSearch } from "./search";

import "../domain.css";
import "./payment-links.css";

const route = getRouteApi("/payment-links");

const ALL = "all";
const ACTIVE = "active";
const INACTIVE = "inactive";

const STATUS_ITEMS = {
	[ALL]: ALL_STATUSES_LABEL,
	[ACTIVE]: "Active",
	[INACTIVE]: "Inactive",
};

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
	{ ...idColumn((link) => link.id), hiddenByDefault: true },
	{
		id: "url",
		header: "URL",
		kind: "id",
		priority: 1,
		required: true,
		cell: (link) => (
			<span className="payment-link-url">
				<span className="domain-cell__clip" translate="no" title={link.url}>
					{link.url}
				</span>
				<CopyButton value={link.url} subject="payment link URL" />
				<Button
					variant="ghost"
					size="icon-xs"
					nativeButton={false}
					aria-label="Open payment link"
					render={<a href={link.url} target="_blank" rel="noreferrer" />}
				>
					<ExternalLink aria-hidden="true" />
				</Button>
			</span>
		),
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
		cell: (link) => <TimeCell iso={link.createdAt} />,
	},
];

export const PaymentLinksListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const query = useMemo(() => paymentLinkQueryFromSearch(search), [search]);
	const list = usePaymentLinkList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<PaymentLinksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const filterValue =
		search.active === undefined ? ALL : search.active ? ACTIVE : INACTIVE;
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

				<div className="domain-list__tools">
					<div className="domain-list__group">
						<Select
							items={STATUS_ITEMS}
							value={filterValue}
							onValueChange={(next: unknown) => {
								const value = String(next);
								setSearch({
									active:
										value === ACTIVE
											? true
											: value === INACTIVE
												? false
												: undefined,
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
								<SelectItem value={ALL}>{STATUS_ITEMS[ALL]}</SelectItem>
								<SelectItem value={ACTIVE}>{STATUS_ITEMS[ACTIVE]}</SelectItem>
								<SelectItem value={INACTIVE}>
									{STATUS_ITEMS[INACTIVE]}
								</SelectItem>
							</SelectContent>
						</Select>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh payment links"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={LINK_COLUMNS}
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
						label="Payment links"
						columns={LINK_COLUMNS}
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						empty={
							filtered === null ? (
								<DomainEmpty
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
						noun="Payment links"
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
