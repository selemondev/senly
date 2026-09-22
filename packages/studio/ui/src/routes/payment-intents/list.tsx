import { Badge } from "@senly/ui/badge";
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
import { getRouteApi } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { useMemo } from "react";
import type { KeyboardEvent, ReactElement } from "react";

import { paymentIntentStatusSchema } from "../../../../src/lanes/domain/contract";
import {
	formatDate,
	formatMoney,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { usePaymentIntentList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { PAGE_SIZES, paymentIntentQueryFromSearch } from "./search";
import type { PaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/");

const SKELETON_ROWS = 8;
const COUNT = new Intl.NumberFormat();

/**
 * The columns are the payment intent's own fields in the order a reader
 * scans them: what it is, where it stands, whose it is, how much, through
 * whom, and when.
 */
const HEADERS = [
	"Payment intent",
	"Status",
	"Customer",
	"Amount",
	"Provider",
	"Created",
];

/** The status filter's "no filter" option — a Select needs a non-empty value. */
const ALL = "__all";

export const PaymentIntentsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => paymentIntentQueryFromSearch(search), [search]);
	const list = usePaymentIntentList(client, query);

	const setSearch = (patch: Partial<PaymentIntentsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// A changed filter re-cuts the result set, so the cursor and its trail no
	// longer describe anything — reset the pager alongside the filter.
	const resetPager = {
		starting_after: undefined,
		ending_before: undefined,
		trail: [] as string[],
	};

	const rows = list.data?.data ?? [];
	const canOlder = list.data?.hasMore ?? false;
	const canNewer = search.ending_before !== undefined;
	const last = rows[rows.length - 1];

	const page = search.trail.length + (canNewer ? 1 : 0);
	const from = page * search.limit + 1;
	const to = page * search.limit + rows.length;

	const openIntent = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/payment-intents/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	const onRowKeyDown = (
		event: KeyboardEvent<HTMLTableRowElement>,
		id: string,
	): void => {
		// Nested controls own their Enter key.
		if (event.key !== "Enter" || event.target !== event.currentTarget) return;
		event.preventDefault();
		openIntent(id);
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Payment intents</h1>

				<div className="domain-list__tools">
					<Select
						value={search.status ?? ALL}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								status:
									value === ALL
										? undefined
										: paymentIntentStatusSchema.parse(value),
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
							<SelectItem value={ALL}>All statuses</SelectItem>
							{paymentIntentStatusSchema.options.map((status) => (
								<SelectItem key={status} value={status}>
									{status}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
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

			{search.customer === undefined ? null : (
				<div className="domain-chip-group">
					<span className="domain-chip">
						<span className="domain-chip__value">
							customer {search.customer}
						</span>
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label="Clear customer filter"
							onClick={() => setSearch({ customer: undefined, ...resetPager })}
						>
							<X size={13} aria-hidden="true" />
						</Button>
					</span>
				</div>
			)}

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				/>
			) : (
				<>
					<div className="domain-rows" data-busy={list.isFetching}>
						<Table className="domain-rows__table">
							<TableHeader>
								<TableRow>
									{HEADERS.map((header) => (
										<TableHead
											key={header}
											className={
												header === "Amount" ? "domain-cell--amount" : undefined
											}
										>
											{header}
										</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{list.isPending ? (
									Array.from({ length: SKELETON_ROWS }, (_, row) => (
										<TableRow key={row} className="domain-rows__row" aria-busy>
											{HEADERS.map((header) => (
												<TableCell key={header}>
													<Skeleton className="domain-line" />
												</TableCell>
											))}
										</TableRow>
									))
								) : rows.length === 0 ? (
									<TableRow className="domain-rows__row domain-rows__row--empty">
										<TableCell colSpan={HEADERS.length}>
											<div className="domain-empty">
												<p className="domain-empty__title">
													No payment intents match this view
												</p>
												<p className="domain-empty__body">
													Payment intents appear here as your app creates them.
												</p>
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((intent) => (
										<TableRow
											key={intent.id}
											className="domain-rows__row domain-rows__row--link"
											role="link"
											tabIndex={0}
											aria-label={`Open payment intent ${intent.id}`}
											onClick={() => openIntent(intent.id)}
											onKeyDown={(event) => onRowKeyDown(event, intent.id)}
										>
											<TableCell className="domain-rows__id" title={intent.id}>
												{shortId(intent.id)}
											</TableCell>
											<TableCell>
												<Badge
													variant="secondary"
													className="domain-status"
													data-tone={statusTone(intent.status)}
												>
													{intent.status}
												</Badge>
											</TableCell>
											<TableCell
												className="domain-cell--muted"
												title={intent.customerId ?? undefined}
											>
												{orDash(intent.customerId)}
											</TableCell>
											<TableCell className="domain-cell--amount">
												{formatMoney(intent.amount, intent.currency)}
											</TableCell>
											<TableCell className="domain-cell--muted">
												{intent.provider}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={intent.createdAt}
											>
												{formatDate(intent.createdAt)}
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
								: `Showing ${COUNT.format(from)}-${COUNT.format(to)}`}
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
									aria-label="Payment intents per page"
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
