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
	Plus,
	RefreshCw,
	Search,
	X,
} from "lucide-react";
import { debounce, defaultRateLimit, parseAsString, useQueryState } from "nuqs";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { formatDate } from "../../lib/domain-format";
import { useDiscountList } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { DiscountStateBadge, redemptionsLabel } from "./detail";
import { discountQueryFromSearch, PAGE_SIZES } from "./search";
import type { DiscountActiveFilter, DiscountsSearch } from "./search";
import { DiscountCreateSheet } from "./write";
import { discountValueLabel, durationLabel } from "./write-form";

const route = getRouteApi("/discounts/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const COUNT = new Intl.NumberFormat();

/**
 * What a reader scans discounts for: which code, what it takes off and for
 * how long, how much of it is spent, and whether it still redeems.
 */
const HEADERS = [
	{ label: "Code", amount: false },
	{ label: "Name", amount: false },
	{ label: "Value", amount: true },
	{ label: "Duration", amount: false },
	{ label: "Redemptions", amount: true },
	{ label: "State", amount: false },
	{ label: "Created", amount: false },
] as const;

/** What each filter value reads as in the trigger; the raw value is not a label. */
const ACTIVE_ITEMS: Record<DiscountActiveFilter, string> = {
	all: "All discounts",
	active: "Active",
	inactive: "Inactive",
};

/** The SDK's cap on a code; a longer term is an invalid query. */
const CODE_MAX_LENGTH = 50;

export const DiscountsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => discountQueryFromSearch(search), [search]);
	const list = useDiscountList(client, query);

	// The products list's search box, exactly: nuqs holds the typed code and
	// debounces its URL write, so one pause is one request. See
	// `routes/customers/list.tsx` for the reasoning behind every option.
	const [term, setTerm] = useQueryState(
		"code",
		parseAsString.withDefault("").withOptions({
			history: "replace",
			limitUrlUpdates: debounce(250),
			clearOnDefault: true,
		}),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The code the rows on screen were fetched with, which the box runs ahead
	// of by the debounce: the empty state names what the lane answered.
	const committed = search.code.trim();

	const setSearch = (patch: Partial<DiscountsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// A changed filter re-cuts the result set, so the cursor and its trail no
	// longer describe anything.
	const resetPager: Pick<
		DiscountsSearch,
		"starting_after" | "ending_before" | "trail"
	> = {
		starting_after: undefined,
		ending_before: undefined,
		trail: [],
	};

	// A no-op on the first page, which keeps typing from replacing the URL on
	// every keystroke; it runs before the `setTerm` it accompanies, so nuqs
	// composes its write from the cleared pager.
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
		setSearch({ active: "all", ...resetPager });
		void setTerm("", { limitUrlUpdates: defaultRateLimit });
	};

	const rows = list.data?.data ?? [];
	const canOlder = list.data?.hasMore ?? false;
	const canNewer = search.ending_before !== undefined;
	const last = rows[rows.length - 1];

	const page = search.trail.length + (canNewer ? 1 : 0);
	const from = page * search.limit + 1;
	const to = page * search.limit + rows.length;
	const filtered = search.active !== "all" || committed !== "";
	// Full sentences per case rather than fragments glued together. The lane
	// matches a whole code in any case, so the empty search says that.
	const emptyTitle =
		committed !== ""
			? search.active === "active"
				? `No active discount has the code "${committed}"`
				: search.active === "inactive"
					? `No inactive discount has the code "${committed}"`
					: `No discount has the code "${committed}"`
			: search.active === "active"
				? "No active discounts"
				: search.active === "inactive"
					? "No inactive discounts"
					: "No discounts yet";
	const emptyBody =
		committed !== ""
			? "The search matches a whole code, in any case."
			: search.active === "active"
				? "No discount on this instance is active."
				: search.active === "inactive"
					? "Inactive discounts appear here once one is switched off."
					: "Discounts appear here as soon as your app or Studio creates them.";

	const openDiscount = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/discounts/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Discounts</h1>

				<div className="domain-list__tools">
					<Select
						items={ACTIVE_ITEMS}
						value={search.active}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								active:
									value === "active" || value === "inactive" ? value : "all",
								...resetPager,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by active"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All discounts</SelectItem>
							<SelectItem value="active">Active</SelectItem>
							<SelectItem value="inactive">Inactive</SelectItem>
						</SelectContent>
					</Select>
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={term}
							placeholder="Search by code"
							aria-label="Search discounts by code"
							autoComplete="off"
							spellCheck={false}
							translate="no"
							maxLength={CODE_MAX_LENGTH}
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
								? "Create discount — unavailable, this connector is read-only"
								: "Create discount"
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Create discount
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
										<TableHead
											key={header.label}
											className={
												header.amount ? "domain-cell--amount" : undefined
											}
										>
											{header.label}
										</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{list.isPending ? (
									Array.from({ length: SKELETON_ROWS }, (_, row) => (
										<TableRow key={row} className="domain-rows__row" aria-busy>
											<TableCell>
												<Skeleton className="domain-line domain-line--external" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--name" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--external" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--external" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--external" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--external" />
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
									rows.map((discount) => (
										<TableRow
											key={discount.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the discount for the pointer; the
											// code is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openDiscount(discount.id);
											}}
										>
											<TableCell className="domain-rows__name">
												<Link
													to="/discounts/$id"
													params={{ id: discount.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
													title={discount.code}
												>
													<span className="domain-row-link__id" translate="no">
														{discount.code}
													</span>
												</Link>
											</TableCell>
											<TableCell className="domain-rows__email">
												{discount.name === null || discount.name === "" ? (
													<span className="domain-cell--muted">—</span>
												) : (
													<span title={discount.name}>{discount.name}</span>
												)}
											</TableCell>
											<TableCell className="domain-cell--amount">
												{discountValueLabel(discount)}
											</TableCell>
											<TableCell className="domain-rows__phone">
												{durationLabel(discount)}
											</TableCell>
											<TableCell className="domain-cell--amount">
												{redemptionsLabel(discount)}
											</TableCell>
											<TableCell>
												<DiscountStateBadge state={discount.state} />
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={discount.createdAt}
											>
												{formatDate(discount.createdAt)}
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
									aria-label="Discounts per page"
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
			<DiscountCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
