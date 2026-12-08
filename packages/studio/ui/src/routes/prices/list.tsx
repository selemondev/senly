import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/react/combobox";
import { getRouteApi, Link } from "@tanstack/react-router";
import { DollarSign, RefreshCw, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";

import {
	priceStatusSchema,
	priceTypeSchema,
	pricingModelSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	PriceCatalogRow,
	PriceType,
} from "../../../../src/lanes/domain/contract";
import {
	CountCell,
	EmptyCell,
	LinkedRecordCell,
	TextCell,
} from "../../components/cells";
import { ListCountBadge } from "../../components/count-badge";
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
import {
	DomainPager,
	listTotal,
	pagerTotal,
} from "../../components/domain-pager";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { moneyTitle, shortId } from "../../lib/domain-format";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useDomainOverview,
	useFacetCounts,
	useProduct,
	usePriceList,
	useProductList,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { PRICING_MODEL_LABELS } from "../products/detail";
import { intervalText, pricingText } from "../products/pricing";
import { useListHotkeys } from "../use-list-hotkeys";
import { priceQueryFromSearch } from "./search";
import type { PricesSearch } from "./search";
import { PRICE_STATUSES, PriceStatusBadge } from "./status";

const route = getRouteApi("/prices/");

const TYPE_LABELS: Record<PriceType, string> = {
	ONE_TIME: "One-time",
	RECURRING: "Recurring",
	METERED: "Usage-based",
};

const STATUS_OPTIONS = priceStatusSchema.options.map((status) => ({
	value: status,
	label: PRICE_STATUSES[status].label,
}));

const TYPE_OPTIONS = priceTypeSchema.options.map((type) => ({
	value: type,
	label: TYPE_LABELS[type],
}));

const MODEL_OPTIONS = pricingModelSchema.options.map((model) => ({
	value: model,
	label: PRICING_MODEL_LABELS[model],
}));

const PICKER_LIMIT = 10;
const SEARCH_MAX_LENGTH = 100;

const ProductPicker = ({
	inputRef,
	value,
	onValueChange,
}: {
	inputRef: RefObject<HTMLInputElement | null>;
	value: string | undefined;
	onValueChange: (productId: string | undefined) => void;
}): ReactElement => {
	const client = useDomainClient();
	const [applied, setApplied] = useState("");
	const box = useSearchTerm(applied, setApplied);
	const committed = applied.trim();

	const results = useProductList(client, {
		limit: PICKER_LIMIT,
		search: committed === "" ? undefined : committed,
	});
	const chosen = useProduct(client, value ?? "", value !== undefined);
	const names: Record<string, string> = Object.fromEntries(
		(results.data?.data ?? []).map((product) => [product.id, product.name]),
	);
	if (chosen.data !== undefined) {
		names[chosen.data.product.id] = chosen.data.product.name;
	}

	return (
		<div className="domain-list__group">
			<Combobox
				items={(results.data?.data ?? []).map((product) => product.id)}
				value={value ?? null}
				filter={null}
				itemToStringLabel={(id: unknown) =>
					names[String(id)] ?? shortId(String(id))
				}
				onInputValueChange={(next: string) => box.change(next)}
				onValueChange={(next: unknown) =>
					onValueChange(typeof next === "string" ? next : undefined)
				}
			>
				<ComboboxInput
					ref={inputRef}
					className="invoice-customer-filter"
					placeholder="Filter by product"
					aria-label="Filter by product"
					autoComplete="off"
					spellCheck={false}
					maxLength={SEARCH_MAX_LENGTH}
					onKeyDown={(event) => {
						if (event.key === "Enter") box.submit();
					}}
				/>
				<ComboboxContent>
					<ComboboxEmpty>
						{results.isFetching
							? "Searching products…"
							: committed === ""
								? "No products yet."
								: `No product name contains “${committed}”.`}
					</ComboboxEmpty>
					<ComboboxList>
						{(id: string) => (
							<ComboboxItem key={id} value={id}>
								{names[id] ?? id}
							</ComboboxItem>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
			{value === undefined ? null : (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label="Clear product filter"
					onClick={() => {
						box.clear();
						onValueChange(undefined);
					}}
				>
					<X aria-hidden="true" />
				</Button>
			)}
		</div>
	);
};

const PRICE_COLUMNS: ReadonlyArray<DomainColumn<PriceCatalogRow>> = [
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		required: true,
		title: (price) =>
			price.unitAmount === null
				? undefined
				: moneyTitle(price.unitAmount, price.currency),
		cell: (price) => (
			<Link
				to="/prices/$id"
				params={{ id: price.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{pricingText(price, price.tierCount) ?? <EmptyCell />}
			</Link>
		),
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		title: (price) =>
			price.isDefault
				? `${price.productName ?? "Deleted product"} · Default price`
				: (price.productName ?? undefined),
		cell: (price) => (
			<span className="domain-cell__label">
				<LinkedRecordCell
					link={{
						to: "/products/$id",
						params: { id: price.productId },
					}}
					id={price.productId}
					label={price.productName}
					deleted={price.productName === null}
				/>
				{price.isDefault ? (
					<Badge variant="outline" className="price-default-badge">
						Default
					</Badge>
				) : null}
			</span>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (price) => <PriceStatusBadge price={price} />,
	},
	{
		id: "interval",
		header: "Interval",
		kind: "text",
		priority: 2,
		cell: (price) => <TextCell value={intervalText(price)} />,
	},
	{
		id: "model",
		header: "Pricing model",
		kind: "text",
		priority: 3,
		cell: (price) => PRICING_MODEL_LABELS[price.model],
	},
	{
		id: "meter",
		header: "Meter",
		kind: "text",
		priority: 2,
		cell: (price) => (
			<LinkedRecordCell
				link={{ to: "/meters/$id", params: { id: price.meterId ?? "" } }}
				id={price.meterId}
				label={price.meterName}
			/>
		),
	},
	{
		id: "subscriptions",
		header: "Subscriptions",
		kind: "count",
		priority: 2,
		title: () => "Live subscriptions on this price",
		cell: (price) => <CountCell value={price.subscriptionCount} />,
	},
	{
		id: "trial",
		header: "Trial",
		kind: "count",
		priority: 3,
		hiddenByDefault: true,
		title: (price) =>
			price.trialPeriodDays === null ? undefined : "Trial period in days",
		cell: (price) =>
			price.trialPeriodDays === null ? (
				<EmptyCell />
			) : (
				`${price.trialPeriodDays} ${price.trialPeriodDays === 1 ? "day" : "days"}`
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		sortable: true,
		cell: (price) => <TimeCell iso={price.createdAt} />,
	},
	idColumn((price) => price.id),
];

export const PricesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const productInput = useRef<HTMLInputElement>(null);

	const query = useMemo(() => priceQueryFromSearch(search), [search]);
	const list = usePriceList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.prices;
	const chosenProduct = useProduct(
		client,
		search.product ?? "",
		search.product !== undefined,
	);

	const setSearch = (patch: Partial<PricesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("prices", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "prices",
		search: { ref: productInput, label: "Filter prices by product" },
		hasRows: list.error === null && rows.length > 0,
	});

	const statusCounts = useFacetCounts(client, "prices", "status");
	const typeCounts = useFacetCounts(client, "prices", "type");
	const modelCounts = useFacetCounts(client, "prices", "model");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] = [];
	if (search.product !== undefined) {
		filters.push({
			kind: "value",
			label: "product",
			value:
				chosenProduct.data?.product.name ??
				rows[0]?.productName ??
				shortId(search.product),
		});
	}
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.status.map((status) => PRICE_STATUSES[status].label),
			),
		});
	}
	if (search.type !== undefined) {
		filters.push({
			kind: "value",
			label: "billing",
			value: facetValueText(search.type.map((type) => TYPE_LABELS[type])),
		});
	}
	if (search.model !== undefined) {
		filters.push({
			kind: "value",
			label: "model",
			value: facetValueText(
				search.model.map((model) => PRICING_MODEL_LABELS[model]),
			),
		});
	}
	const filtered = emptyFilterCopy("prices", filters);
	const filteredTotal = listTotal(total, filters.length, [
		{ counts: statusCounts, selected: search.status },
		{ counts: typeCounts, selected: search.type },
		{ counts: modelCounts, selected: search.model },
	]);
	const headerCount =
		filtered === null
			? total
			: list.isPending
				? undefined
				: pagerTotal(pager, filteredTotal);
	const clearFilters = (): void => {
		setSearch({
			product: undefined,
			status: undefined,
			type: undefined,
			model: undefined,
			...firstPage,
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Prices</h1>
					{overview.error === null ? (
						<ListCountBadge count={headerCount} filtered={filtered !== null} />
					) : null}
				</div>
			</div>

			<DataTableToolbar
				filters={
					<>
						<ProductPicker
							inputRef={productInput}
							value={search.product}
							onValueChange={(product) => setSearch({ product, ...firstPage })}
						/>
						<FacetFilter
							title="Status"
							options={STATUS_OPTIONS}
							counts={statusCounts}
							selected={search.status ?? []}
							onChange={(values) => {
								const parsed = priceStatusSchema.array().safeParse(values);
								setSearch({
									status:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
						<FacetFilter
							title="Billing"
							options={TYPE_OPTIONS}
							counts={typeCounts}
							selected={search.type ?? []}
							onChange={(values) => {
								const parsed = priceTypeSchema.array().safeParse(values);
								setSearch({
									type:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
						<FacetFilter
							title="Model"
							options={MODEL_OPTIONS}
							counts={modelCounts}
							selected={search.model ?? []}
							onChange={(values) => {
								const parsed = pricingModelSchema.array().safeParse(values);
								setSearch({
									model:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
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
							aria-label="Refresh prices"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={PRICE_COLUMNS}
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
						label="Prices"
						columns={PRICE_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(price) => ({
							open: (
								<Link
									to="/prices/$id"
									params={{ id: price.id }}
									state={{ from: "list" }}
								/>
							),
							table: "prices",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<DollarSign />}
									title="No prices yet"
									body="Prices appear here once a product has one. Add them from a product’s page."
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
		</div>
	);
};
