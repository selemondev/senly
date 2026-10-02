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
	PriceType,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { shortId, statusTone } from "../../lib/domain-format";
import { STATUS_FILTER_LABEL } from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useProduct, usePriceList, useProductList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import {
	formatBilling,
	formatPriceMoney,
	PRICING_MODEL_LABELS,
} from "../products/detail";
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

/**
 * The unset status is the lane's default, which leaves archived prices out:
 * archiving is final, so an archived price shows only under Archived.
 */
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

/** How many products the picker offers per search; typing narrows it. */
const PICKER_LIMIT = 10;
/** The product search's cap; a longer term is an invalid query. */
const SEARCH_MAX_LENGTH = 100;

/**
 * The product filter: a search over product names, answered by the lane's
 * product search rather than a list loaded whole. The chosen product is read
 * on its own, so a shared link still names it.
 */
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
		<div className="price-filter">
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
					className="price-filter__input"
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

const PRICE_COLUMNS: ReadonlyArray<DomainColumn<PriceListRow>> = [
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (price) => (
			<Link
				to="/prices/$id"
				params={{ id: price.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{formatPriceMoney(price)}
			</Link>
		),
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		title: (price) => price.productName ?? undefined,
		cell: (price) =>
			// The product was soft-deleted; its page is gone.
			price.productName === null ? (
				<span className="domain-cell--muted">Deleted product</span>
			) : (
				<Link
					to="/products/$id"
					params={{ id: price.productId }}
					className="domain-row-link"
				>
					<span className="domain-cell__clip">{price.productName}</span>
				</Link>
			),
	},
	{
		id: "billing",
		header: "Billing",
		kind: "text",
		priority: 2,
		cell: (price) => formatBilling(price),
	},
	{
		id: "model",
		header: "Model",
		kind: "text",
		priority: 3,
		className: "domain-cell--muted",
		cell: (price) => PRICING_MODEL_LABELS[price.model],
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
					{price.isDefault ? (
						<StatusBadge tone="neutral">Default</StatusBadge>
					) : null}
				</StatusCell>
			);
		},
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (price) => <TimeCell iso={price.createdAt} />,
	},
	{
		id: "id",
		header: "ID",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		title: (price) => price.id,
		cell: (price) => <span translate="no">{shortId(price.id)}</span>,
	},
];

export const PricesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const productInput = useRef<HTMLInputElement>(null);

	const query = useMemo(() => priceQueryFromSearch(search), [search]);
	const list = usePriceList(client, query);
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
		// Named as the picker names it. Until that read lands, a row on this
		// page carries the name; with neither, the id stands in.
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
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
