import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/combobox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";

import type {
	PriceListRow,
	PriceSummary,
	PriceType,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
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
import { formatMoney, shortId, statusTone } from "../../lib/domain-format";
import { STATUS_FILTER_LABEL } from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useDomainOverview,
	useProduct,
	usePriceList,
	useProductList,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { formatBilling, PRICING_MODEL_LABELS } from "../products/detail";
import { useListHotkeys } from "../use-list-hotkeys";
import { priceStatus } from "./detail";
import { priceQueryFromSearch } from "./search";
import type {
	PriceModelFilter,
	PricesSearch,
	PriceStatusFilter,
	PriceTypeFilter,
} from "./search";

const route = getRouteApi("/prices/");

const COUNT = new Intl.NumberFormat();

/** The lane's default leaves archived prices out, so an archived price shows only under Archived. */
const STATUS_ITEMS: Record<PriceStatusFilter, string> = {
	all: "Active and inactive",
	active: "Active",
	inactive: "Inactive",
	archived: "Archived",
};

const TYPE_ITEMS: Record<PriceTypeFilter, string> = {
	all: "All billing",
	ONE_TIME: "One-time",
	RECURRING: "Recurring",
	METERED: "Usage-based",
};

const MODEL_ITEMS: Record<PriceModelFilter, string> = {
	all: "All models",
	...PRICING_MODEL_LABELS,
};

const PICKER_LIMIT = 10;
/** The product search's cap; a longer term is an invalid query. */
const SEARCH_MAX_LENGTH = 100;

/** Searches product names through the lane; the chosen product is read on its own so a shared link names it. */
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
				// The lane already matched the names; the list is not filtered twice.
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
					size="icon"
					aria-label="Clear product filter"
					onClick={() => {
						box.clear();
						onValueChange(undefined);
					}}
				>
					<X size={14} aria-hidden="true" />
				</Button>
			)}
		</div>
	);
};

/** Graduated and volume prices carry their amounts in tiers, which the list rows do not include. */
const priceAmount = (price: PriceListRow): ReactElement | string =>
	price.model === "TIERED" ||
	price.model === "VOLUME" ||
	price.unitAmount === null ? (
		<span className="domain-cell__empty">—</span>
	) : (
		formatMoney(price.unitAmount, price.currency)
	);

/** The interval alone; whether usage is metered has its own column. */
export const priceInterval = (price: PriceSummary): string =>
	formatBilling(
		price.type === "METERED" ? { ...price, type: "RECURRING" } : price,
	);

/** Usage type applies to recurring prices only, so a one-time price has none. */
export const priceUsage = (price: PriceSummary): ReactElement | string => {
	if (price.type === "METERED") return "Metered";
	if (price.type === "RECURRING") return "Licensed";
	return <span className="domain-cell__empty">—</span>;
};

const PRICE_COLUMNS: ReadonlyArray<DomainColumn<PriceListRow>> = [
	idColumn((price) => price.id),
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
				<Link
					to="/prices/$id"
					params={{ id: price.id }}
					state={{ from: "list" }}
					className="domain-rows__link"
				>
					{/* The product was soft-deleted while this price remains. */}
					{price.productName === null ? (
						<span className="domain-cell--muted">Deleted product</span>
					) : (
						<span className="domain-cell__clip">{price.productName}</span>
					)}
				</Link>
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
		cell: (price) => {
			const status = priceStatus(price);
			return (
				<StatusCell>
					<StatusBadge tone={statusTone(status)}>{status}</StatusBadge>
				</StatusCell>
			);
		},
	},
	{
		id: "billing",
		header: "Billing",
		kind: "text",
		priority: 2,
		cell: priceInterval,
	},
	{
		id: "usage",
		header: "Usage",
		kind: "text",
		priority: 3,
		cell: priceUsage,
	},
	{
		id: "model",
		header: "Model",
		kind: "text",
		priority: 3,
		cell: (price) => PRICING_MODEL_LABELS[price.model],
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 2,
		cell: priceAmount,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (price) => <TimeCell iso={price.createdAt} />,
	},
];

export const PricesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const productInput = useRef<HTMLInputElement>(null);

	const query = useMemo(() => priceQueryFromSearch(search), [search]);
	const list = usePriceList(client, query);
	// The overview already caches the total, so the cursor-paged list never counts the table.
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.prices;
	// The picker reads the chosen product too; this shares its cached answer.
	const chosenProduct = useProduct(
		client,
		search.product ?? "",
		search.product !== undefined,
	);

	const setSearch = (patch: Partial<PricesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "prices",
		search: { ref: productInput, label: "Filter prices by product" },
		hasRows: list.error === null && rows.length > 0,
	});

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
	if (search.status !== "all") {
		filters.push({
			kind: "value",
			label: "status",
			value: STATUS_ITEMS[search.status],
		});
	}
	if (search.type !== "all") {
		filters.push({
			kind: "value",
			label: "billing",
			value: TYPE_ITEMS[search.type],
		});
	}
	if (search.model !== "all") {
		filters.push({
			kind: "value",
			label: "model",
			value: MODEL_ITEMS[search.model],
		});
	}
	const filtered = emptyFilterCopy("prices", filters);
	const clearFilters = (): void => {
		setSearch({
			product: undefined,
			status: "all",
			type: "all",
			model: "all",
			...firstPage,
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Prices</h1>
					{total === undefined ? null : (
						<Badge variant="secondary">{COUNT.format(total)}</Badge>
					)}
				</div>

				<div className="domain-list__tools">
					<ProductPicker
						inputRef={productInput}
						value={search.product}
						onValueChange={(product) => setSearch({ product, ...firstPage })}
					/>
					<Select
						items={STATUS_ITEMS}
						value={search.status}
						onValueChange={(next: unknown) => {
							const status = Object.keys(STATUS_ITEMS).find(
								(key): key is PriceStatusFilter => key === next,
							);
							setSearch({ status: status ?? "all", ...firstPage });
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
					<Select
						items={TYPE_ITEMS}
						value={search.type}
						onValueChange={(next: unknown) => {
							const type = Object.keys(TYPE_ITEMS).find(
								(key): key is PriceType | "all" => key === next,
							);
							setSearch({ type: type ?? "all", ...firstPage });
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by billing"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{Object.entries(TYPE_ITEMS).map(([type, label]) => (
								<SelectItem key={type} value={type}>
									{label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<Select
							items={MODEL_ITEMS}
							value={search.model}
							onValueChange={(next: unknown) => {
								const model = Object.keys(MODEL_ITEMS).find(
									(key): key is PricingModel | "all" => key === next,
								);
								setSearch({ model: model ?? "all", ...firstPage });
							}}
						>
							<SelectTrigger
								className="domain-filter"
								aria-label="Filter by model"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{Object.entries(MODEL_ITEMS).map(([model, label]) => (
									<SelectItem key={model} value={model}>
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
						label="Prices"
						columns={PRICE_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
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
						noun="Prices"
						// The overview total covers every unarchived price, not a filtered page.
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
