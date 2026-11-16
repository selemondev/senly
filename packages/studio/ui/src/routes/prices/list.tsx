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
	PriceCatalogRow,
	PriceType,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
import {
	CountCell,
	EmptyCell,
	LinkedRecordCell,
	TextCell,
} from "../../components/cells";
import { ColumnsMenu } from "../../components/columns-menu";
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
import { moneyTitle, shortId } from "../../lib/domain-format";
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
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { PRICING_MODEL_LABELS } from "../products/detail";
import { intervalText, pricingText } from "../products/pricing";
import { useListHotkeys } from "../use-list-hotkeys";
import { priceQueryFromSearch } from "./search";
import type {
	PriceModelFilter,
	PricesSearch,
	PriceStatusFilter,
	PriceTypeFilter,
} from "./search";
import { PRICE_STATUSES, PriceStatusBadge } from "./status";

const route = getRouteApi("/prices/");

const COUNT = new Intl.NumberFormat();

const STATUS_ITEMS: Record<PriceStatusFilter, string> = {
	all: "Active and inactive",
	active: PRICE_STATUSES.active.label,
	inactive: PRICE_STATUSES.inactive.label,
	archived: PRICE_STATUSES.archived.label,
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
	idColumn((price) => price.id),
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
		cell: (price) => (
			<StatusCell>
				<PriceStatusBadge price={price} />
			</StatusCell>
		),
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
							aria-label="Refresh prices"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={PRICE_COLUMNS}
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
						label="Prices"
						columns={PRICE_COLUMNS}
						visibleColumns={search.columns}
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
