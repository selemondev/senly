import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Box, PackagePlus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { ProductListRow } from "../../../../src/lanes/domain/contract";
import { CountCell, EmptyCell, TextCell } from "../../components/cells";
import { ListCountBadge } from "../../components/count-badge";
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
import {
	DomainPager,
	listTotal,
	pagerTotal,
} from "../../components/domain-pager";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useDomainOverview, useProductList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { ActiveFacet } from "../active-facet";

import "../domain.css";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { initialPricesSearch } from "../prices/search";
import { useListHotkeys } from "../use-list-hotkeys";
import { pricingText, productPricingText } from "./pricing";
import { productQueryFromSearch } from "./search";
import type { ProductsSearch } from "./search";
import { ProductCreateDialog } from "./write";

const route = getRouteApi("/products/");

const COUNT = new Intl.NumberFormat("en-US");

const SEARCH_MAX_LENGTH = 100;

const PRODUCT_COLUMNS: ReadonlyArray<DomainColumn<ProductListRow>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		required: true,
		className: "domain-rows__name",
		title: (product) => product.description ?? product.name,
		cell: (product) => (
			<Link
				to="/products/$id"
				params={{ id: product.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{product.name}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (product) => (
			<StatusBadge tone={product.active ? "positive" : "neutral"}>
				{product.active ? "Active" : "Archived"}
			</StatusBadge>
		),
	},
	{
		id: "pricing",
		header: "Pricing",
		kind: "text",
		priority: 1,
		title: (product) =>
			product.priceCount > 1 && product.defaultPrice !== null
				? `Default price: ${pricingText(product.defaultPrice, product.defaultPriceTierCount) ?? "—"}`
				: undefined,
		cell: (product) => <TextCell value={productPricingText(product)} clip />,
	},
	{
		id: "prices",
		header: "Prices",
		kind: "count",
		priority: 2,
		cell: (product) =>
			product.priceCount === 0 ? (
				<CountCell value={0} />
			) : (
				<Link
					to="/prices"
					search={{ ...initialPricesSearch, product: product.id }}
					className="domain-rows__link"
				>
					{COUNT.format(product.priceCount)}
				</Link>
			),
	},
	{
		id: "subscriptions",
		header: "Subscriptions",
		kind: "count",
		priority: 2,
		title: () => "Live subscriptions on any price of this product",
		cell: (product) => <CountCell value={product.subscriptionCount} />,
	},
	{
		id: "benefits",
		header: "Benefits",
		kind: "count",
		priority: 3,
		cell: (product) => <CountCell value={product.benefitCount} />,
	},
	{
		id: "type",
		header: "Good or service",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		cell: (product) =>
			product.type === null ? (
				<EmptyCell />
			) : product.type === "service" ? (
				"Service"
			) : (
				"Good"
			),
	},
	{
		id: "updated",
		header: "Updated",
		kind: "datetime",
		priority: 3,
		hiddenByDefault: true,
		cell: (product) => <TimeCell iso={product.updatedAt} />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		sortable: true,
		cell: (product) => <TimeCell iso={product.createdAt} />,
	},
	idColumn((product) => product.id),
];

export const ProductsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => productQueryFromSearch(search), [search]);
	const list = useProductList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.products;

	const setSearch = (patch: Partial<ProductsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("products", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const box = useSearchTerm(search.q, (term) =>
		setSearch({ q: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	const committed = search.q.trim();

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "products",
		search: { ref: searchInput, label: "Search products" },
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create product", run: () => setCreating(true) },
	});

	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] = [];
	if (search.status !== "all") {
		filters.push({
			kind: "value",
			label: "status",
			value: search.status === "active" ? "Active" : "Archived",
		});
	}
	if (committed !== "") {
		filters.push({ kind: "term", label: "name", value: committed });
	}
	const filtered = emptyFilterCopy("products", filters);
	const filteredTotal = listTotal(total, filters.length);
	const headerCount =
		filtered === null
			? total
			: list.isPending
				? undefined
				: pagerTotal(pager, filteredTotal);
	const clearFilters = (): void => {
		box.clear();
		setSearch({ status: "all", ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Products</h1>
					{overview.error === null ? (
						<ListCountBadge count={headerCount} filtered={filtered !== null} />
					) : null}
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create product", READ_ONLY_REASON)
								: "Create product"
						}
						onClick={() => setCreating(true)}
					>
						<PackagePlus aria-hidden="true" data-icon="inline-start" />
						Create product
					</Button>
				</div>
			</div>

			<DataTableToolbar
				search={
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search by name"
							aria-label="Search products by name"
							autoComplete="off"
							spellCheck={false}
							maxLength={SEARCH_MAX_LENGTH}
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
				filters={
					<ActiveFacet
						value={
							search.status === "all" ? undefined : search.status === "active"
						}
						onChange={(active) =>
							setSearch({
								status:
									active === undefined ? "all" : active ? "active" : "archived",
								...firstPage,
							})
						}
					/>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh products"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={PRODUCT_COLUMNS}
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
						label="Products"
						columns={PRODUCT_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(product) => ({
							open: (
								<Link
									to="/products/$id"
									params={{ id: product.id }}
									state={{ from: "list" }}
								/>
							),
							table: "products",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Box />}
									title="No products yet"
									body="Products appear here as soon as the app or Studio creates them."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<PackagePlus
													aria-hidden="true"
													data-icon="inline-start"
												/>
												Create product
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
						total={filteredTotal}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
			<ProductCreateDialog open={creating} onOpenChange={setCreating} />
		</div>
	);
};
