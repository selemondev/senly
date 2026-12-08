import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, ShoppingCart, X } from "lucide-react";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import type { DiscountListRow } from "../../../../src/lanes/domain/contract";
import { IdCell, TextCell } from "../../components/cells";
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
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useDiscountList, useListTotal } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { CheckoutTabs } from "../checkout-sessions/tabs";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import {
	DiscountStatusCell,
	redemptionsText,
	restrictionsText,
} from "../discounts/list-cells";
import { discountValueLabel } from "../discounts/write-form";
import { useListHotkeys } from "../use-list-hotkeys";
import { promotionCodeQueryFromSearch } from "./search";
import type { PromotionCodesSearch } from "./search";

import "../domain.css";

const route = getRouteApi("/promotion-codes");

const CODE_MAX_LENGTH = 50;

const PROMOTION_CODE_COLUMNS: ReadonlyArray<DomainColumn<DiscountListRow>> = [
	{
		id: "code",
		header: "Code",
		kind: "id",
		priority: 1,
		required: true,
		cell: (discount) => (
			<IdCell value={discount.code} subject="code" shorten={(code) => code} />
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (discount) => <DiscountStatusCell discount={discount} />,
	},
	{
		id: "discount",
		header: "Discount",
		kind: "text",
		priority: 1,
		title: (discount) => discount.id,
		cell: (discount) => (
			<Link
				to="/discounts/$id"
				params={{ id: discount.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{discount.name === null || discount.name === "" ? (
					<span translate="no">{discount.code}</span>
				) : (
					discount.name
				)}
			</Link>
		),
	},
	{
		id: "value",
		header: "Value",
		kind: "money",
		priority: 2,
		cell: (discount) => discountValueLabel(discount),
	},
	{
		id: "redemptions",
		header: "Redemptions",
		kind: "count",
		priority: 2,
		title: (discount) =>
			discount.maxUses === null ? "No redemption limit" : undefined,
		cell: (discount) => redemptionsText(discount),
	},
	{
		id: "restrictions",
		header: "Restrictions",
		kind: "text",
		priority: 2,
		cell: (discount) => <TextCell value={restrictionsText(discount)} clip />,
	},
	{
		id: "starts",
		header: "Starts",
		kind: "date",
		priority: 3,
		cell: (discount) => <TimeCell iso={discount.startsAt} format="date" />,
	},
	{
		id: "expires",
		header: "Expires",
		kind: "date",
		priority: 2,
		cell: (discount) => <TimeCell iso={discount.expiresAt} format="date" />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (discount) => <TimeCell iso={discount.createdAt} />,
	},
	{ ...idColumn((discount) => discount.id), hiddenByDefault: true },
];

export const PromotionCodesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const query = useMemo(() => promotionCodeQueryFromSearch(search), [search]);
	const list = useDiscountList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<PromotionCodesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"promotion-codes",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const box = useSearchTerm(search.code, (term) =>
		setSearch({ code: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);
	const committed = search.code.trim();

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "promotion_codes",
		search: { ref: searchInput, label: "Search promotion codes" },
		hasRows: list.error === null && rows.length > 0,
	});

	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] =
		committed === "" ? [] : [{ kind: "term", label: "code", value: committed }];
	const filtered = emptyFilterCopy("promotion codes", filters);
	const total = useListTotal(client, "promotion_codes", filtered === null);
	const clearFilters = (): void => {
		box.clear();
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<CheckoutTabs view="codes" />
				</div>
			</div>

			<DataTableToolbar
				search={
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search by exact code"
							aria-label="Search promotion codes by exact code"
							autoComplete="off"
							spellCheck={false}
							translate="no"
							maxLength={CODE_MAX_LENGTH}
							onChange={(event) => box.change(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") box.submit();
							}}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{box.term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear search"
									onClick={() => {
										box.clear();
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
				}
				filters={null}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh promotion codes"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={PROMOTION_CODE_COLUMNS}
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
						label="Promotion codes"
						columns={PROMOTION_CODE_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(discount) => ({
							open: (
								<Link
									to="/discounts/$id"
									params={{ id: discount.id }}
									state={{ from: "list" }}
								/>
							),
							table: "discounts",
						})}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<ShoppingCart />}
									title="No promotion codes yet"
									body="Discount codes appear here once the app or Studio creates a discount."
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
		</div>
	);
};
