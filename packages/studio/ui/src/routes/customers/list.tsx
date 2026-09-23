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
	RefreshCw,
	Search,
	UserPlus,
	X,
} from "lucide-react";
import { debounce, defaultRateLimit, parseAsString, useQueryState } from "nuqs";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { formatDate, orDash, shortId } from "../../lib/domain-format";
import { useCustomerList, useDomainOverview } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "./client";

import "../domain.css";
import { DomainErrorPanel } from "./errors";
import { customerName } from "./format";
import { customerQueryFromSearch, PAGE_SIZES } from "./search";
import type { CustomersSearch } from "./search";
import { CustomerCreateDialog } from "./write";

const route = getRouteApi("/customers/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const COUNT = new Intl.NumberFormat();

/**
 * The columns are the customer object's own fields, in the order a reader
 * scans them: who they are, how to reach them, what the API calls them, and
 * when they arrived. Nothing derived or decorative — the id is here because
 * it is the handle every API call and log line uses.
 */
const HEADERS = ["Name", "Email", "Phone", "ID", "External ID", "Created"];

export const CustomersListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => customerQueryFromSearch(search), [search]);
	const list = useCustomerList(client, query);
	// The instance-wide customer count is an aggregate the overview already
	// asks for and caches, so the header can name the whole set without the
	// list lane having to count a table it pages by cursor.
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.customers;

	// nuqs owns the one scalar this box types. The state it hands back updates
	// on every keystroke, so the input stays responsive, while `debounce`
	// holds the URL write — and with it the router's search state and the
	// request the lane makes — until the reader pauses: a ten-character email
	// is one request and one URL update rather than ten of each.
	// `history: "replace"` keeps typing out of the back button's path, and
	// `clearOnDefault` drops `?q=` from the URL once the box is empty again
	// rather than leaving an empty key behind. The term reaches the URL
	// untrimmed: `customerQueryFromSearch` already trims it and drops an empty
	// one, and trimming on the way in would eat the space between two words
	// as the reader types it.
	const [term, setTerm] = useQueryState(
		"q",
		parseAsString.withDefault("").withOptions({
			history: "replace",
			limitUrlUpdates: debounce(250),
			clearOnDefault: true,
		}),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// What the rows on screen were actually fetched with, which the box's own
	// state runs ahead of by the debounce: the empty state has to name the
	// term the lane answered, not the one still being typed. Trimmed to match
	// `customerQueryFromSearch`, so a box holding nothing but spaces reads as
	// no search at all.
	const committed = (search.q ?? "").trim();

	const setSearch = (patch: Partial<CustomersSearch>): void => {
		// `replace` keeps the URL shareable without turning every page step
		// into a history entry the back button has to walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// A new term always lands on the first page: a cursor from the previous
	// result set names a row this one may not contain, and the trail behind it
	// describes pages of a different result set. This reset stays on
	// `navigate` rather than moving into nuqs because `trail` is an array, and
	// the router serialises arrays as repeated keys (`?trail=a&trail=b`) to
	// match the query string the lane parses, where nuqs would write a single
	// comma-joined key. It runs before the `setTerm` it accompanies, so the
	// cleared pager is already in `location.search` by the time nuqs composes
	// its own write from it, and it is a no-op on the first page, which keeps
	// typing from replacing the URL on every keystroke.
	const resetPager = (): void => {
		if (
			search.starting_after === undefined &&
			search.ending_before === undefined &&
			search.trail.length === 0
		) {
			return;
		}
		setSearch({
			starting_after: undefined,
			ending_before: undefined,
			trail: [],
		});
	};

	const changeSearch = (value: string): void => {
		resetPager();
		void setTerm(value);
	};

	const clearSearch = (): void => {
		resetPager();
		// Clearing is a decision rather than typing, so `defaultRateLimit`
		// skips the debounce and the list comes back on the click.
		void setTerm("", { limitUrlUpdates: defaultRateLimit });
	};

	const rows = list.data?.data ?? [];
	// `hasMore` is the lane's over-fetch verdict in the direction it paged,
	// which is always "older" for the pager: the cursor it produces is
	// `ending_before`. The way back is the trail, not a verdict.
	const canOlder = list.data?.hasMore ?? false;
	const canNewer = search.ending_before !== undefined;
	const last = rows[rows.length - 1];

	// Cursor paging has no offset to count from, but the pager's own history
	// has one: the cursor on screen is one hop, and every cursor behind it in
	// the trail is another. That is the page index, and the page size turns it
	// into the position of the first row on screen.
	const page = search.trail.length + (canNewer ? 1 : 0);
	const from = page * search.limit + 1;
	const to = page * search.limit + rows.length;

	const openCustomer = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/customers/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Customers</h1>
				{total === undefined ? null : (
					<Badge variant="secondary">{COUNT.format(total)}</Badge>
				)}

				<div className="domain-list__tools">
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={term}
							placeholder="Search name, email or phone"
							aria-label="Search customers by name, email or phone"
							autoComplete="off"
							spellCheck={false}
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
						// Disabled, never hidden: a missing button reads as a missing
						// feature, and the reason belongs where a screen reader finds
						// it rather than in a tooltip a keyboard never opens.
						aria-label={
							handshake.readOnly
								? "Create customer — unavailable, this connector is read-only"
								: "Create customer"
						}
						onClick={() => setCreating(true)}
					>
						<UserPlus size={14} aria-hidden="true" data-icon="inline-start" />
						Create customer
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
					{committed === "" ? null : (
						<Button variant="outline" size="sm" onClick={clearSearch}>
							Clear search
						</Button>
					)}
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
										// The skeleton wears the finished row's layout, so the
										// table does not resize under the reader when the read
										// lands.
										<TableRow key={row} className="domain-rows__row" aria-busy>
											<TableCell>
												<Skeleton className="domain-line domain-line--name" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--email" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--phone" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--id" />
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
												<p className="domain-empty__title">
													{committed === ""
														? "No customers yet"
														: `No customers match ${committed}`}
												</p>
												<p className="domain-empty__body">
													{committed === ""
														? "Customers appear here as soon as your app creates them."
														: "No name, email or phone number here contains that."}
												</p>
												{committed === "" ? null : (
													<Button
														variant="outline"
														size="sm"
														onClick={clearSearch}
													>
														Clear search
													</Button>
												)}
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((customer) => (
										<TableRow
											key={customer.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the person for the pointer; the
											// name is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openCustomer(customer.id);
											}}
										>
											<TableCell className="domain-rows__name">
												<Link
													to="/customers/$id"
													params={{ id: customer.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
												>
													{customerName(customer)}
												</Link>
											</TableCell>
											<TableCell className="domain-rows__email">
												{orDash(customer.email)}
											</TableCell>
											<TableCell className="domain-rows__phone">
												{orDash(customer.phoneNumber)}
											</TableCell>
											<TableCell
												className="domain-rows__id"
												title={customer.id}
												translate="no"
											>
												{shortId(customer.id)}
											</TableCell>
											<TableCell className="domain-rows__external">
												{orDash(customer.externalId)}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={customer.createdAt}
											>
												{formatDate(customer.createdAt)}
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
								: committed === "" && total !== undefined
									? `Showing ${COUNT.format(from)}–${COUNT.format(to)} of ${COUNT.format(total)}`
									: `Showing ${COUNT.format(from)}–${COUNT.format(to)}`}
						</span>

						<div className="domain-pager__controls">
							<Select
								value={String(search.limit)}
								onValueChange={(next: unknown) => {
									const size = Number(next);
									// A different page size re-cuts the pages, so the trail of
									// cursors behind this one no longer describes anything.
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										starting_after: undefined,
										ending_before: undefined,
										trail: [],
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Customers per page"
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
										// cursor of the page before this one, and an empty trail
										// means that page was the first one.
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
			<CustomerCreateDialog open={creating} onOpenChange={setCreating} />
		</div>
	);
};
