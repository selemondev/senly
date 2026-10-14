import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { PackagePlus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { ProductListRow } from "../../../../src/lanes/domain/contract";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney } from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useDomainOverview, useProductList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { priceInterval, priceUsage } from "../prices/list";
import { useListHotkeys } from "../use-list-hotkeys";
import { PRICING_MODEL_LABELS } from "./detail";
import { productQueryFromSearch } from "./search";
import type { ProductsSearch, ProductStatusFilter } from "./search";
import { ProductCreateDialog } from "./write";

const route = getRouteApi("/products/");

const COUNT = new Intl.NumberFormat("en-US");

const STATUS_ITEMS: Record<ProductStatusFilter, string> = {
	all: ALL_STATUSES_LABEL,
	active: "Active",
	archived: "Archived",
};

/** The lane's cap on a name search; a longer term is an invalid query. */
const SEARCH_MAX_LENGTH = 100;

const EMPTY = <span className="domain-cell__empty">—</span>;

const PRODUCT_COLUMNS: ReadonlyArray<DomainColumn<ProductListRow>> = [
	idColumn((product) => product.id),
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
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
			<StatusCell>
				<StatusBadge tone={product.active ? "positive" : "neutral"}>
					{product.active ? "Active" : "Archived"}
				</StatusBadge>
			</StatusCell>
		),
	},
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 3,
		cell: (product) =>
			product.type === null
				? EMPTY
				: product.type === "service"
					? "Service"
					: "Good",
	},
	{
		id: "model",
		header: "Model",
		kind: "text",
		priority: 3,
		className: "domain-cell--muted",
		cell: (product) =>
			product.defaultPrice === null
				? EMPTY
				: PRICING_MODEL_LABELS[product.defaultPrice.model],
	},
	{
		id: "billing",
		header: "Billing",
		kind: "text",
		priority: 2,
		className: "domain-cell--muted",
		cell: (product) =>
			product.defaultPrice === null
				? EMPTY
				: priceInterval(product.defaultPrice),
	},
	{
		id: "usage",
		header: "Usage",
		kind: "text",
		priority: 3,
		className: "domain-cell--muted",
		cell: (product) =>
			product.defaultPrice === null ? EMPTY : priceUsage(product.defaultPrice),
	},
	{
		id: "price",
		header: "Price",
		kind: "money",
		priority: 2,
		// Tiered and volume prices have no single amount; their model sits in Model.
		cell: (product) => {
			const price = product.defaultPrice;
			return price === null ||
				price.unitAmount === null ||
				price.model === "TIERED" ||
				price.model === "VOLUME"
				? EMPTY
				: formatMoney(price.unitAmount, price.currency);
		},
	},
	{
		id: "prices",
		header: "Prices",
		kind: "count",
		priority: 3,
		cell: (product) => COUNT.format(product.priceCount),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (product) => <TimeCell iso={product.createdAt} />,
	},
];

export const ProductsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => productQueryFromSearch(search), [search]);
	const list = useProductList(client, query);
	// The overview already caches the total, so the cursor-paged list never counts the table.
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.products;

	const setSearch = (patch: Partial<ProductsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Untrimmed, so typing a space between words survives; a new term resets the cursor to page one.
	const box = useSearchTerm(search.q, (term) =>
		setSearch({ q: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The box runs ahead of the fetch, so the empty state names the term the lane answered.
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
	const clearFilters = (): void => {
		box.clear();
		setSearch({ status: "all", ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Products</h1>
					{total === undefined ? null : (
						<Badge variant="secondary">{COUNT.format(total)}</Badge>
					)}
				</div>

				<div className="domain-list__tools">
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
										// The button leaves with the term, so focus returns to the box.
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
					<div className="domain-list__group">
						<Select
							items={STATUS_ITEMS}
							value={search.status}
							onValueChange={(next: unknown) => {
								const value = String(next);
								setSearch({
									status:
										value === "active" || value === "archived" ? value : "all",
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
								{Object.entries(STATUS_ITEMS).map(([status, label]) => (
									<SelectItem key={status} value={status}>
										{label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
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

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, not hidden, so the reason reaches screen readers instead of a tooltip.
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create product", READ_ONLY_REASON)
								: "Create product"
						}
						onClick={() => setCreating(true)}
					>
						<PackagePlus
							size={14}
							aria-hidden="true"
							data-icon="inline-start"
						/>
						Create product
					</Button>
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
						label="Products"
						columns={PRODUCT_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No products yet"
									body="Products appear here as soon as the app or Studio creates them."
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
						noun="Products"
						// The overview total covers the whole catalog, not a filtered page.
						total={filtered === null ? total : undefined}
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
