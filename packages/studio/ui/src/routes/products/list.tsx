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
import {
	ChevronLeft,
	ChevronRight,
	PackagePlus,
	RefreshCw,
	Search,
	X,
} from "lucide-react";
import { debounce, defaultRateLimit, parseAsString, useQueryState } from "nuqs";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { formatDate } from "../../lib/domain-format";
import { useDomainOverview, useProductList } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { formatBilling, formatPriceAmount } from "./detail";
import { PAGE_SIZES, productQueryFromSearch } from "./search";
import type { ProductsSearch, ProductStatusFilter } from "./search";
import { ProductCreateDialog } from "./write";

const route = getRouteApi("/products/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const COUNT = new Intl.NumberFormat();

/**
 * What a reader scans a catalog for: which product, whether it still sells,
 * what it costs by default, and when it arrived.
 */
const HEADERS = ["Name", "Status", "Default price", "Created"];

/** What each filter value reads as in the trigger; the raw value is not a label. */
const STATUS_ITEMS: Record<ProductStatusFilter, string> = {
	all: "All statuses",
	active: "Active",
	archived: "Archived",
};

/** The lane's cap on a name search; a longer term is an invalid query. */
const SEARCH_MAX_LENGTH = 100;

export const ProductsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => productQueryFromSearch(search), [search]);
	const list = useProductList(client, query);
	// The overview already counts products (soft-deleted excluded, archived
	// included), so the header names the whole catalog without the list lane
	// counting a table it pages by cursor.
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.products;

	// The customers list's search box, exactly: nuqs holds the typed term and
	// debounces its URL write, so one pause is one request. See
	// `routes/customers/list.tsx` for the reasoning behind every option.
	const [term, setTerm] = useQueryState(
		"q",
		parseAsString.withDefault("").withOptions({
			history: "replace",
			limitUrlUpdates: debounce(250),
			clearOnDefault: true,
		}),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The term the rows on screen were fetched with, which the box runs ahead
	// of by the debounce: the empty state names what the lane answered.
	const committed = search.q.trim();

	const setSearch = (patch: Partial<ProductsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// A changed filter re-cuts the result set, so the cursor and its trail no
	// longer describe anything.
	const resetPager: Pick<
		ProductsSearch,
		"starting_after" | "ending_before" | "trail"
	> = {
		starting_after: undefined,
		ending_before: undefined,
		trail: [],
	};

	// A no-op on the first page, which keeps typing from replacing the URL on
	// every keystroke; it runs before the `setTerm` it accompanies, as on the
	// customers list, so nuqs composes its write from the cleared pager.
	const leaveFirstPage = (): void => {
		if (
			search.starting_after === undefined &&
			search.ending_before === undefined &&
			search.trail.length === 0
		) {
			return;
		}
		setSearch(resetPager);
	};

	const changeSearch = (value: string): void => {
		leaveFirstPage();
		void setTerm(value);
	};

	const clearSearch = (): void => {
		leaveFirstPage();
		// Clearing is a decision rather than typing, so the list comes back on
		// the click instead of after the debounce.
		void setTerm("", { limitUrlUpdates: defaultRateLimit });
	};

	const clearFilters = (): void => {
		setSearch({ status: "all", ...resetPager });
		void setTerm("", { limitUrlUpdates: defaultRateLimit });
	};

	const rows = list.data?.data ?? [];
	const canOlder = list.data?.hasMore ?? false;
	const canNewer = search.ending_before !== undefined;
	const last = rows[rows.length - 1];

	const page = search.trail.length + (canNewer ? 1 : 0);
	const from = page * search.limit + 1;
	const to = page * search.limit + rows.length;
	const filtered = search.status !== "all" || committed !== "";
	// Full sentences per case rather than fragments glued together.
	const statusWord = search.status === "all" ? "" : `${search.status} `;
	const emptyTitle =
		committed !== ""
			? `No ${statusWord}products match "${committed}"`
			: search.status === "archived"
				? "No archived products"
				: search.status === "active"
					? "No active products"
					: "No products yet";
	const emptyBody =
		committed !== ""
			? "No product name here contains that."
			: search.status === "archived"
				? "Archived products appear here once a product is archived."
				: search.status === "active"
					? "No product on this instance is active."
					: "Products appear here as soon as your app or Studio creates them.";

	const openProduct = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/products/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Products</h1>
				{total === undefined ? null : (
					<Badge variant="secondary">{COUNT.format(total)}</Badge>
				)}

				<div className="domain-list__tools">
					<Select
						items={STATUS_ITEMS}
						value={search.status}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								status:
									value === "active" || value === "archived" ? value : "all",
								...resetPager,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by status"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All statuses</SelectItem>
							<SelectItem value="active">Active</SelectItem>
							<SelectItem value="archived">Archived</SelectItem>
						</SelectContent>
					</Select>
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={term}
							placeholder="Search by name"
							aria-label="Search products by name"
							autoComplete="off"
							spellCheck={false}
							maxLength={SEARCH_MAX_LENGTH}
							onChange={(event) => changeSearch(event.target.value)}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear search"
									onClick={() => {
										clearSearch();
										// The button leaves with the term; the reader keeps typing.
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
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
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						// Disabled, never hidden, with the reason where a screen reader
						// finds it.
						aria-label={
							handshake.readOnly
								? "Create product — unavailable, this connector is read-only"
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
											<TableCell>
												<Skeleton className="domain-line domain-line--name" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--id" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--email" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--date" />
											</TableCell>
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
									rows.map((product) => (
										<TableRow
											key={product.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the product for the pointer; the
											// name is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openProduct(product.id);
											}}
										>
											<TableCell className="domain-rows__name">
												<Link
													to="/products/$id"
													params={{ id: product.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
												>
													{product.name}
												</Link>
											</TableCell>
											<TableCell>
												<Badge
													variant="secondary"
													className="domain-status"
													data-tone={product.active ? "positive" : "neutral"}
												>
													{product.active ? "Active" : "Archived"}
												</Badge>
											</TableCell>
											<TableCell>
												{product.defaultPrice === null ? (
													<span className="domain-cell--muted">—</span>
												) : (
													<div className="domain-cell__stack">
														<span className="domain-cell__lead">
															{formatPriceAmount(product.defaultPrice)}
														</span>
														<span className="domain-cell--muted">
															{formatBilling(product.defaultPrice)}
														</span>
													</div>
												)}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={product.createdAt}
											>
												{formatDate(product.createdAt)}
											</TableCell>
										</TableRow>
									))
								)}
							</TableBody>
						</Table>
					</div>

					<div className="domain-pager">
						<span className="domain-pager__range">
							{rows.length === 0
								? null
								: !filtered && total !== undefined
									? `Showing ${COUNT.format(from)}–${COUNT.format(to)} of ${COUNT.format(total)}`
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
									aria-label="Products per page"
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
			<ProductCreateDialog open={creating} onOpenChange={setCreating} />
		</div>
	);
};
