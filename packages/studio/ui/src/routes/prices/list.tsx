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
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";

import type {
	PriceType,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
import { formatDate, shortId, statusTone } from "../../lib/domain-format";
import { useProduct, usePriceList, useProductList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import {
	formatBilling,
	formatPriceAmount,
	PRICING_MODEL_LABELS,
} from "../products/detail";
import { priceStatus } from "./detail";
import { PAGE_SIZES, priceQueryFromSearch } from "./search";
import type {
	PriceModelFilter,
	PricesSearch,
	PriceStatusFilter,
	PriceTypeFilter,
} from "./search";

const route = getRouteApi("/prices/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const COUNT = new Intl.NumberFormat();

/**
 * What a reader scans prices for: what it charges, whose it is, how it
 * charges and bills, whether it still sells, and when it arrived.
 */
const HEADERS = ["Price", "Product", "Model", "Billing", "Status", "Created"];

/** "All" is the lane's default, which leaves archived prices out. */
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
 * product search rather than a list loaded whole (spec Ruling 9). The chosen
 * product is read on its own, so a shared link still names it.
 */
const ProductPicker = ({
	value,
	onValueChange,
}: {
	value: string | undefined;
	onValueChange: (productId: string | undefined) => void;
}): ReactElement => {
	const client = useDomainClient();
	const [term, setTerm] = useState("");
	const [committed, setCommitted] = useState("");
	// One request per pause in typing, not per keystroke.
	useEffect(() => {
		const timer = setTimeout(() => setCommitted(term.trim()), 250);
		return () => clearTimeout(timer);
	}, [term]);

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
				onInputValueChange={(next: string) => setTerm(next)}
				onValueChange={(next: unknown) =>
					onValueChange(typeof next === "string" ? next : undefined)
				}
			>
				<ComboboxInput
					className="price-filter__input"
					placeholder="Filter by product"
					aria-label="Filter by product"
					autoComplete="off"
					spellCheck={false}
					maxLength={SEARCH_MAX_LENGTH}
				/>
				<ComboboxContent>
					<ComboboxEmpty>
						{results.isFetching
							? "Searching products…"
							: committed === ""
								? "No products yet."
								: `No product name contains "${committed}".`}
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
						setTerm("");
						onValueChange(undefined);
					}}
				>
					<X size={14} aria-hidden="true" />
				</Button>
			)}
		</div>
	);
};

export const PricesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => priceQueryFromSearch(search), [search]);
	const list = usePriceList(client, query);

	const setSearch = (patch: Partial<PricesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// A changed filter re-cuts the result set, so the cursor and its trail no
	// longer describe anything.
	const resetPager: Pick<
		PricesSearch,
		"starting_after" | "ending_before" | "trail"
	> = {
		starting_after: undefined,
		ending_before: undefined,
		trail: [],
	};

	const clearFilters = (): void => {
		setSearch({
			product: undefined,
			status: "all",
			type: "all",
			model: "all",
			...resetPager,
		});
	};

	const rows = list.data?.data ?? [];
	const canOlder = list.data?.hasMore ?? false;
	const canNewer = search.ending_before !== undefined;
	const last = rows[rows.length - 1];

	const page = search.trail.length + (canNewer ? 1 : 0);
	const from = page * search.limit + 1;
	const to = page * search.limit + rows.length;

	// Every filter in force, named, so an empty page says which ones to undo.
	const applied = [
		search.product === undefined ? null : "this product",
		search.status === "all" ? null : `status ${STATUS_ITEMS[search.status]}`,
		search.type === "all" ? null : `billing ${TYPE_ITEMS[search.type]}`,
		search.model === "all" ? null : `model ${MODEL_ITEMS[search.model]}`,
	].filter((part) => part !== null);
	const filtered = applied.length > 0;
	const emptyTitle = filtered
		? "No prices match these filters"
		: "No prices yet";
	const emptyBody = filtered
		? `Nothing matches ${applied.join(", ")}.`
		: "Prices appear here once a product has one. Add them from a product's page.";

	const openPrice = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/prices/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Prices</h1>

				<div className="domain-list__tools">
					<ProductPicker
						value={search.product}
						onValueChange={(product) => setSearch({ product, ...resetPager })}
					/>
					<Select
						items={STATUS_ITEMS}
						value={search.status}
						onValueChange={(next: unknown) => {
							const status = Object.keys(STATUS_ITEMS).find(
								(key): key is PriceStatusFilter => key === next,
							);
							setSearch({ status: status ?? "all", ...resetPager });
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by status"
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
							setSearch({ type: type ?? "all", ...resetPager });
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
					<Select
						items={MODEL_ITEMS}
						value={search.model}
						onValueChange={(next: unknown) => {
							const model = Object.keys(MODEL_ITEMS).find(
								(key): key is PricingModel | "all" => key === next,
							);
							setSearch({ model: model ?? "all", ...resetPager });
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

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{filtered ? (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					) : null}
				</DomainErrorPanel>
			) : (
				<>
					<div
						className="domain-rows"
						data-busy={list.isFetching}
						aria-busy={list.isFetching}
					>
						<Table className="domain-rows__table">
							<TableHeader>
								<TableRow>
									{HEADERS.map((header) => (
										<TableHead key={header}>{header}</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{list.isPending ? (
									Array.from({ length: SKELETON_ROWS }, (_, row) => (
										<TableRow key={row} className="domain-rows__row" aria-busy>
											{HEADERS.map((header) => (
												<TableCell key={header}>
													<Skeleton className="domain-line domain-line--id" />
												</TableCell>
											))}
										</TableRow>
									))
								) : rows.length === 0 ? (
									<TableRow className="domain-rows__row domain-rows__row--empty">
										<TableCell colSpan={HEADERS.length}>
											<div className="domain-empty">
												<p className="domain-empty__title">{emptyTitle}</p>
												<p className="domain-empty__body">{emptyBody}</p>
												{filtered ? (
													<Button
														variant="outline"
														size="sm"
														onClick={clearFilters}
													>
														Clear filters
													</Button>
												) : null}
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((price) => {
										const status = priceStatus(price);
										return (
											<TableRow
												key={price.id}
												className="domain-rows__row domain-rows__row--link"
												// The whole row opens the price for the pointer; the
												// amount is the real link, so Tab, Enter and Cmd/Ctrl-
												// or middle-click behave as on any link. The product
												// cell is a link of its own and keeps its click.
												onClick={(event) => {
													if (
														event.target instanceof Element &&
														event.target.closest("a") !== null
													)
														return;
													openPrice(price.id);
												}}
											>
												<TableCell className="domain-rows__name">
													<span className="domain-chip-group">
														<Link
															to="/prices/$id"
															params={{ id: price.id }}
															state={{ from: "list" }}
															className="domain-rows__link"
														>
															{formatPriceAmount(price)}
														</Link>
														{price.isDefault ? (
															<Badge variant="outline">Default</Badge>
														) : null}
													</span>
												</TableCell>
												<TableCell>
													{price.productName === null ? (
														// The product was soft-deleted; its page is gone.
														<span className="domain-cell--muted">
															Deleted product
														</span>
													) : (
														<Link
															to="/products/$id"
															params={{ id: price.productId }}
															className="domain-row-link"
														>
															{price.productName}
														</Link>
													)}
												</TableCell>
												<TableCell className="domain-cell--muted">
													{PRICING_MODEL_LABELS[price.model]}
												</TableCell>
												<TableCell className="domain-cell--muted">
													{formatBilling(price)}
												</TableCell>
												<TableCell>
													<Badge
														variant="secondary"
														className="domain-status"
														data-tone={statusTone(status)}
													>
														{status}
													</Badge>
												</TableCell>
												<TableCell
													className="domain-rows__created"
													title={price.createdAt}
												>
													{formatDate(price.createdAt)}
												</TableCell>
											</TableRow>
										);
									})
								)}
							</TableBody>
						</Table>
					</div>

					<div className="domain-pager">
						<span className="domain-pager__range">
							{rows.length === 0
								? null
								: `Showing ${COUNT.format(from)}–${COUNT.format(to)}`}
						</span>

						<div className="domain-pager__controls">
							<Select
								value={String(search.limit)}
								onValueChange={(next: unknown) => {
									const size = Number(next);
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										...resetPager,
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Prices per page"
								>
									<SelectValue>
										{(selected: unknown) => `${String(selected)} per page`}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{PAGE_SIZES.map((size) => (
										<SelectItem key={size} value={String(size)}>
											{size} per page
										</SelectItem>
									))}
								</SelectContent>
							</Select>

							<Button
								variant="outline"
								size="icon"
								aria-label="Previous page"
								disabled={!canNewer}
								focusableWhenDisabled
								onClick={() =>
									setSearch({
										// Pop the hop that led here: the last trail entry is the
										// cursor of the page before this one.
										ending_before: search.trail[search.trail.length - 1],
										trail: search.trail.slice(0, -1),
										starting_after: undefined,
									})
								}
							>
								<ChevronLeft size={14} aria-hidden="true" />
							</Button>
							<Button
								variant="outline"
								size="icon"
								aria-label="Next page"
								disabled={!canOlder || last === undefined}
								focusableWhenDisabled
								onClick={() =>
									setSearch({
										ending_before: last?.id,
										trail:
											search.ending_before === undefined
												? []
												: [...search.trail, search.ending_before],
										starting_after: undefined,
									})
								}
							>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</div>
					</div>
				</>
			)}
		</div>
	);
};
