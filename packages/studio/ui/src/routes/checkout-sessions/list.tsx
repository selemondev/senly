import { Button } from "@senly/ui/button";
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
import { ChevronLeft, ChevronRight, Plus, RefreshCw, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import { checkoutSessionStatusSchema } from "../../../../src/lanes/domain/contract";
import type { CheckoutSessionStatus } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { cursorPager, firstPage, showingLabel } from "../../lib/cursor-pager";
import { formatDate, shortId } from "../../lib/domain-format";
import { useCheckoutSessionList } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	CHECKOUT_SESSION_STATUS_LABELS,
	CheckoutSessionStatusBadge,
	formatSessionAmount,
	MODE_LABELS,
} from "./detail";
import { checkoutSessionQueryFromSearch, PAGE_SIZES } from "./search";
import type { CheckoutSessionsSearch } from "./search";
import { CheckoutSessionCreateSheet } from "./write";

const route = getRouteApi("/checkout-sessions/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const COUNT = new Intl.NumberFormat();

const HEADERS = [
	{ label: "Customer", amount: false },
	{ label: "Amount", amount: true },
	{ label: "Items", amount: true },
	{ label: "Status", amount: false },
	{ label: "Mode", amount: false },
	{ label: "Created", amount: false },
	{ label: "Expires", amount: false },
	{ label: "Past expiry", amount: false },
] as const;

/** "all" sends no filter; every other key is a status the lane filters on. */
const STATUS_ITEMS: Record<"all" | CheckoutSessionStatus, string> = {
	all: "All statuses",
	...CHECKOUT_SESSION_STATUS_LABELS,
};

export const CheckoutSessionsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => checkoutSessionQueryFromSearch(search), [search]);
	const list = useCheckoutSessionList(client, query);

	const setSearch = (patch: Partial<CheckoutSessionsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const clearFilters = (): void => {
		setSearch({ status: undefined, customer: undefined, ...firstPage });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	// No search box, so no `/` key.
	const rowsRef = useListHotkeys({
		resource: "checkout_sessions",
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create checkout session", run: () => setCreating(true) },
	});
	const filtered = search.status !== undefined || search.customer !== undefined;
	const status =
		search.status === undefined
			? null
			: CHECKOUT_SESSION_STATUS_LABELS[search.status].toLowerCase();
	// Full sentences per case rather than fragments glued together.
	const emptyTitle =
		search.customer !== undefined
			? status === null
				? "This customer has no checkout sessions"
				: `This customer has no ${status} checkout sessions`
			: status === null
				? "No checkout sessions yet"
				: `No ${status} checkout sessions`;
	const emptyBody = filtered
		? "Clear the filters to see every checkout session."
		: "Checkout sessions appear here as soon as your app, the API or Studio creates them.";

	const openSession = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/checkout-sessions/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Checkout sessions</h1>

				<div className="domain-list__tools">
					<Select
						items={STATUS_ITEMS}
						value={search.status ?? "all"}
						onValueChange={(next: unknown) => {
							const parsed = checkoutSessionStatusSchema.safeParse(next);
							setSearch({
								status: parsed.success ? parsed.data : undefined,
								...firstPage,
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
							{checkoutSessionStatusSchema.options.map((option) => (
								<SelectItem key={option} value={option}>
									{CHECKOUT_SESSION_STATUS_LABELS[option]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<CustomerSelect
							name="customer"
							label="Filter by customer"
							placeholder="Filter by customer"
							className="invoice-customer-filter"
							value={search.customer ?? null}
							invalid={false}
							disabled={false}
							onValueChange={(customer) =>
								setSearch({ customer: customer ?? undefined, ...firstPage })
							}
						/>
						{search.customer === undefined ? null : (
							<Button
								variant="ghost"
								size="icon"
								aria-label="Clear customer filter"
								onClick={() => setSearch({ customer: undefined, ...firstPage })}
							>
								<X size={14} aria-hidden="true" />
							</Button>
						)}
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
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, never hidden, with the reason where a screen reader
						// finds it.
						aria-label={
							handshake.readOnly
								? "New session — unavailable, this connector is read-only"
								: "New session"
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						New session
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
						ref={rowsRef}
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
											{HEADERS.map((header) => (
												<TableCell key={header.label}>
													<Skeleton className="domain-line domain-line--external" />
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
									rows.map((session) => (
										<TableRow
											key={session.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the session for the pointer; the
											// amount is the real link, so Tab, Enter and Cmd/Ctrl-
											// or middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openSession(session.id);
											}}
										>
											<TableCell className="domain-rows__email">
												<Link
													to="/customers/$id"
													params={{ id: session.customerId }}
													className="domain-row-link"
													title={session.customerName ?? session.customerId}
												>
													{session.customerName === null ? (
														<span translate="no">
															{shortId(session.customerId)}
														</span>
													) : (
														<span className="domain-cell__clip">
															{session.customerName}
														</span>
													)}
												</Link>
											</TableCell>
											<TableCell className="domain-cell--amount">
												<Link
													to="/checkout-sessions/$id"
													params={{ id: session.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
													title={`Open ${session.id}`}
												>
													{formatSessionAmount(session)}
												</Link>
											</TableCell>
											<TableCell className="domain-cell--amount">
												{COUNT.format(session.itemCount)}
											</TableCell>
											<TableCell>
												<CheckoutSessionStatusBadge status={session.status} />
											</TableCell>
											<TableCell>{MODE_LABELS[session.mode]}</TableCell>
											<TableCell
												className="domain-rows__created"
												title={session.createdAt}
											>
												{formatDate(session.createdAt)}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={session.expiresAt}
											>
												{formatDate(session.expiresAt)}
											</TableCell>
											{session.pastExpiry ? (
												<TableCell>Yes</TableCell>
											) : (
												<TableCell className="domain-cell--muted">—</TableCell>
											)}
										</TableRow>
									))
								)}
							</TableBody>
						</Table>
					</div>

					<div className="domain-pager">
						<span className="domain-pager__range">{showingLabel(pager)}</span>

						<div className="domain-pager__controls">
							<Select
								value={String(search.limit)}
								onValueChange={(next: string | null) => {
									const size = Number(next);
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										...firstPage,
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Checkout sessions per page"
								>
									<SelectValue>
										{(selected: string) => `${selected} per page`}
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
								disabled={pager.previous === null}
								focusableWhenDisabled
								onClick={() => {
									if (pager.previous !== null) setSearch(pager.previous);
								}}
							>
								<ChevronLeft size={14} aria-hidden="true" />
							</Button>
							<Button
								variant="outline"
								size="icon"
								aria-label="Next page"
								disabled={pager.next === null}
								focusableWhenDisabled
								onClick={() => {
									if (pager.next !== null) setSearch(pager.next);
								}}
							>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</div>
					</div>
				</>
			)}

			<CheckoutSessionCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
