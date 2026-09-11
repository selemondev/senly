import { Avatar, AvatarFallback } from "@senly/ui/avatar";
import { Button } from "@senly/ui/button";
import { Input } from "@senly/ui/input";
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
import { getRouteApi } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { KeyboardEvent, ReactElement } from "react";

import { useCustomerList, useDomainOverview } from "../../lib/queries";
import { useDomainClient } from "./client";

import "./domain.css";
import { DomainErrorPanel } from "./errors";
import { customerInitials, customerName, formatDate, orDash } from "./format";
import { customerQueryFromSearch, PAGE_SIZES } from "./search";
import type { CustomersSearch } from "./search";

const route = getRouteApi("/customers/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

/** How long the box waits before the term becomes a request and a URL. */
const SEARCH_DEBOUNCE_MS = 250;

const COUNT = new Intl.NumberFormat();

/**
 * Cells, in order, for the identity-first projection of `CustomerSummary`.
 * The public `cus_<uuid>` is deliberately absent: it is a key, not a fact
 * about a person, and it lives on the detail page where it can be copied.
 */
const HEADERS = ["Customer", "Phone", "External ID", "Created"];

export const CustomersListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => customerQueryFromSearch(search), [search]);
	const list = useCustomerList(client, query);
	// The instance-wide customer count is an aggregate the overview already
	// asks for and caches, so the header can name the whole set without the
	// list lane having to count a table it pages by cursor.
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.customers;

	const committed = search.q ?? "";
	const [draft, setDraft] = useState(committed);

	const setSearch = (patch: Partial<CustomersSearch>): void => {
		// `replace` keeps the URL shareable without turning every page step
		// into a history entry the back button has to walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Back/forward and the clear button change the term without going through
	// the box, so the box follows the URL rather than owning it.
	useEffect(() => {
		setDraft(committed);
	}, [committed]);

	// Typing is not navigation: the term reaches the URL (and the lane) only
	// once the reader pauses, so a ten-character email is one request and one
	// history-less URL update rather than ten of each. A new term always
	// lands on the first page — a cursor from the previous result set names a
	// row this one may not contain, and the trail behind it describes pages of
	// a different result set.
	useEffect(() => {
		const term = draft.trim();
		if (term === committed) return;
		const timer = setTimeout(() => {
			void navigate({
				search: (prev) => ({
					...prev,
					q: term === "" ? undefined : term,
					starting_after: undefined,
					ending_before: undefined,
					trail: [],
				}),
				replace: true,
			});
		}, SEARCH_DEBOUNCE_MS);
		return () => {
			clearTimeout(timer);
		};
	}, [draft, committed, navigate]);

	const clearSearch = (): void => {
		setDraft("");
		setSearch({
			q: undefined,
			starting_after: undefined,
			ending_before: undefined,
			trail: [],
		});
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
		void navigate({ to: "/customers/$id", params: { id } });
	};

	const onRowKeyDown = (
		event: KeyboardEvent<HTMLTableRowElement>,
		id: string,
	): void => {
		if (event.key !== "Enter") return;
		event.preventDefault();
		openCustomer(id);
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Customers</h1>
				{total === undefined ? null : (
					<span className="domain-list__count">{COUNT.format(total)}</span>
				)}

				<div className="domain-list__tools">
					<div className="domain-search">
						<Search
							size={14}
							className="domain-search__icon"
							aria-hidden="true"
						/>
						<Input
							className="domain-search__input"
							value={draft}
							placeholder="Search email or phone"
							aria-label="Search customers by email or phone"
							autoComplete="off"
							spellCheck={false}
							onChange={(event) => setDraft(event.target.value)}
						/>
						{draft === "" ? null : (
							<Button
								variant="ghost"
								size="icon-xs"
								className="domain-search__clear"
								aria-label="Clear search"
								onClick={clearSearch}
							>
								<X size={13} aria-hidden="true" />
							</Button>
						)}
					</div>
					<Button
						variant="ghost"
						size="icon-sm"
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
					{committed === "" ? null : (
						<Button variant="outline" size="sm" onClick={clearSearch}>
							Clear search
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<div className="domain-rows" data-busy={list.isFetching}>
						<Table className="domain-rows__table">
							<TableHeader>
								<TableRow>
									{HEADERS.map((header) => (
										<TableHead key={header}>{header}</TableHead>
									))}
									<TableHead className="domain-rows__chevron" />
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
												<div className="domain-identity">
													<Skeleton className="domain-identity__avatar-skeleton" />
													<div className="domain-identity__stack">
														<Skeleton className="domain-line domain-line--name" />
														<Skeleton className="domain-line domain-line--email" />
													</div>
												</div>
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--phone" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--id" />
											</TableCell>
											<TableCell>
												<Skeleton className="domain-line domain-line--date" />
											</TableCell>
											<TableCell className="domain-rows__chevron" />
										</TableRow>
									))
								) : rows.length === 0 ? (
									<TableRow className="domain-rows__row domain-rows__row--empty">
										<TableCell colSpan={HEADERS.length + 1}>
											<div className="domain-empty">
												<p className="domain-empty__title">
													{committed === ""
														? "No customers yet"
														: `No customers match ${committed}`}
												</p>
												<p className="domain-empty__body">
													{committed === ""
														? "Customers appear here as soon as your app creates them."
														: "Email and phone are matched exactly, so a partial address finds nothing."}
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
											// The row is the target, not a link inside one of its
											// cells: the reader aims at the person, and a keyboard
											// gets there with Tab and opens it with Enter.
											role="link"
											tabIndex={0}
											aria-label={`Open ${customerName(customer)}`}
											onClick={() => openCustomer(customer.id)}
											onKeyDown={(event) => onRowKeyDown(event, customer.id)}
										>
											<TableCell>
												<div className="domain-identity">
													<Avatar className="domain-identity__avatar">
														<AvatarFallback>
															{customerInitials(customer)}
														</AvatarFallback>
													</Avatar>
													<div className="domain-identity__stack">
														<span className="domain-identity__name">
															{customerName(customer)}
														</span>
														<span className="domain-identity__email">
															{orDash(customer.email)}
														</span>
													</div>
												</div>
											</TableCell>
											<TableCell className="domain-rows__phone">
												{orDash(customer.phoneNumber)}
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
											<TableCell className="domain-rows__chevron">
												<ChevronRight size={14} aria-hidden="true" />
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
									? `Showing ${COUNT.format(from)}-${COUNT.format(to)} of ${COUNT.format(total)}`
									: `Showing ${COUNT.format(from)}-${COUNT.format(to)}`}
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
									<SelectValue />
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
								size="icon-sm"
								aria-label="Previous page"
								disabled={!canNewer}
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
								size="icon-sm"
								aria-label="Next page"
								disabled={!canOlder || last === undefined}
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
