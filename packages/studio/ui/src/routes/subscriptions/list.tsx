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
import { ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import { subscriptionStatusSchema } from "../../../../src/lanes/domain/contract";
import type { SubscriptionStatus } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { cursorPager, firstPage, showingLabel } from "../../lib/cursor-pager";
import { formatDate, shortId } from "../../lib/domain-format";
import { useSubscriptionList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { cancelsAtPeriodEnd } from "./actions";
import { BillingCell, SubscriptionStatusBadge } from "./detail";
import { formatBilledAmount, SUBSCRIPTION_STATUS_LABELS } from "./format";
import { PAGE_SIZES, subscriptionQueryFromSearch } from "./search";
import type { SubscriptionsSearch } from "./search";

const route = getRouteApi("/subscriptions/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const HEADERS = [
	{ label: "Customer", amount: false },
	{ label: "Plan", amount: false },
	{ label: "Price", amount: true },
	{ label: "Billing", amount: false },
	{ label: "Status", amount: false },
	{ label: "Current period end", amount: false },
	{ label: "Cancels at period end", amount: false },
] as const;

/** "all" sends no filter; every other key is a status the lane filters on. */
const STATUS_ITEMS: Record<"all" | SubscriptionStatus, string> = {
	all: "All statuses",
	...SUBSCRIPTION_STATUS_LABELS,
};

export const SubscriptionsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => subscriptionQueryFromSearch(search), [search]);
	const list = useSubscriptionList(client, query);

	const setSearch = (patch: Partial<SubscriptionsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const clearFilters = (): void => {
		setSearch({ status: undefined, customer: undefined, ...firstPage });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "subscriptions",
		hasRows: list.error === null && rows.length > 0,
	});
	const filtered = search.status !== undefined || search.customer !== undefined;
	const status =
		search.status === undefined
			? null
			: SUBSCRIPTION_STATUS_LABELS[search.status].toLowerCase();
	// Full sentences per case rather than fragments glued together.
	const emptyTitle =
		search.customer !== undefined
			? status === null
				? "This customer has no subscriptions"
				: `This customer has no ${status} subscriptions`
			: status === null
				? "No subscriptions yet"
				: `No ${status} subscriptions`;
	const emptyBody = filtered
		? "Clear the filters to see every subscription."
		: "Subscriptions appear here as soon as your app or the API creates them.";

	const openSubscription = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/subscriptions/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Subscriptions</h1>

				<div className="domain-list__tools">
					<Select
						items={STATUS_ITEMS}
						value={search.status ?? "all"}
						onValueChange={(next: unknown) => {
							const parsed = subscriptionStatusSchema.safeParse(next);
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
							{subscriptionStatusSchema.options.map((option) => (
								<SelectItem key={option} value={option}>
									{SUBSCRIPTION_STATUS_LABELS[option]}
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
									rows.map((subscription) => (
										<TableRow
											key={subscription.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the subscription for the pointer;
											// the plan is the real link, so Tab, Enter and Cmd/Ctrl-
											// or middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openSubscription(subscription.id);
											}}
										>
											<TableCell className="domain-rows__email">
												<Link
													to="/customers/$id"
													params={{ id: subscription.customerId }}
													className="domain-row-link"
													title={
														subscription.customerName ?? subscription.customerId
													}
												>
													{subscription.customerName === null ? (
														<span translate="no">
															{shortId(subscription.customerId)}
														</span>
													) : (
														<span className="domain-cell__clip">
															{subscription.customerName}
														</span>
													)}
												</Link>
											</TableCell>
											<TableCell>
												<Link
													to="/subscriptions/$id"
													params={{ id: subscription.id }}
													state={{ from: "list" }}
													className="domain-rows__link domain-cell__lead domain-cell__clip"
													title={
														subscription.plan === null
															? `Open ${subscription.id}`
															: subscription.plan.productName
													}
												>
													{subscription.plan === null ? (
														<span
															className="domain-row-link__id"
															translate="no"
														>
															{shortId(subscription.id)}
														</span>
													) : (
														subscription.plan.productName
													)}
												</Link>
											</TableCell>
											{subscription.plan === null ? (
												<>
													<TableCell className="domain-cell--amount domain-cell--muted">
														—
													</TableCell>
													<TableCell className="domain-cell--muted">
														—
													</TableCell>
												</>
											) : (
												<>
													<TableCell className="domain-cell--amount">
														{formatBilledAmount(subscription.plan)}
													</TableCell>
													<BillingCell price={subscription.plan} />
												</>
											)}
											<TableCell>
												<SubscriptionStatusBadge status={subscription.status} />
											</TableCell>
											<TableCell
												className={
													subscription.currentPeriodEnd === null
														? "domain-cell--muted"
														: undefined
												}
												title={subscription.currentPeriodEnd ?? undefined}
											>
												{formatDate(subscription.currentPeriodEnd)}
											</TableCell>
											{cancelsAtPeriodEnd(subscription) ? (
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
								onValueChange={(next: unknown) => {
									const size = Number(next);
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										...firstPage,
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Subscriptions per page"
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
		</div>
	);
};
