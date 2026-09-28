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
import { getRouteApi, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import { paymentIntentStatusSchema } from "../../../../src/lanes/domain/contract";
import { cursorPager, firstPage, showingLabel } from "../../lib/cursor-pager";
import {
	formatDate,
	formatMoney,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { usePaymentIntentList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { PAYMENT_INTENT_STATUS_LABELS } from "./format";
import { PAGE_SIZES, paymentIntentQueryFromSearch } from "./search";
import type { PaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/");

const SKELETON_ROWS = 8;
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

const STATUS_ITEMS: Record<string, string> = {
	[ALL]: "All statuses",
	...PAYMENT_INTENT_STATUS_LABELS,
};

export const PaymentIntentsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => paymentIntentQueryFromSearch(search), [search]);
	const list = usePaymentIntentList(client, query);

	const setSearch = (patch: Partial<PaymentIntentsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "payment_intents",
		hasRows: list.error === null && rows.length > 0,
	});

	const openIntent = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/payment-intents/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	// What the view is narrowed by, named in the empty state that it explains.
	const filters: string[] = [];
	if (search.status !== undefined) {
		filters.push(
			`status ${PAYMENT_INTENT_STATUS_LABELS[search.status].toLowerCase()}`,
		);
	}
	if (search.customer !== undefined) {
		filters.push(`customer ${search.customer}`);
	}

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Payment intents</h1>

				<div className="domain-list__tools">
					<div className="domain-list__group">
						<Select
							items={STATUS_ITEMS}
							value={search.status ?? ALL}
							onValueChange={(next: unknown) => {
								const value = String(next);
								setSearch({
									status:
										value === ALL
											? undefined
											: paymentIntentStatusSchema.parse(value),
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
								<SelectItem value={ALL}>All statuses</SelectItem>
								{paymentIntentStatusSchema.options.map((status) => (
									<SelectItem key={status} value={status}>
										{PAYMENT_INTENT_STATUS_LABELS[status]}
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

			{search.customer === undefined ? null : (
				<div className="domain-chip-group domain-chip-group--filter">
					<Badge
						variant="outline"
						className="domain-chip"
						title={search.customer}
					>
						<span className="domain-chip__value" translate="no">
							customer {search.customer}
						</span>
					</Badge>
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label="Clear customer filter"
						onClick={() => setSearch({ customer: undefined, ...firstPage })}
					>
						<X size={13} aria-hidden="true" />
					</Button>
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
													{filters.length === 0
														? "No payment intents yet"
														: "No payment intents match these filters"}
												</p>
												<p className="domain-empty__body">
													{filters.length === 0
														? "Payment intents appear here as your app creates them."
														: `Filtered by ${filters.join(" and ")}.`}
												</p>
												{filters.length === 0 ? null : (
													<Button
														variant="outline"
														size="sm"
														onClick={() =>
															setSearch({
																status: undefined,
																customer: undefined,
																...firstPage,
															})
														}
													>
														Clear filters
													</Button>
												)}
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((intent) => (
										<TableRow
											key={intent.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the intent for the pointer; the id
											// is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openIntent(intent.id);
											}}
										>
											<TableCell
												className="domain-rows__id"
												title={intent.id}
												translate="no"
											>
												<Link
													to="/payment-intents/$id"
													params={{ id: intent.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
													aria-label={`Open payment intent ${intent.id}`}
												>
													{shortId(intent.id)}
												</Link>
											</TableCell>
											<TableCell>
												<Badge
													variant="secondary"
													className="domain-status"
													data-tone={statusTone(intent.status)}
												>
													{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
												</Badge>
											</TableCell>
											<TableCell
												className="domain-rows__id"
												title={intent.customerId ?? undefined}
												translate="no"
											>
												{intent.customerId === null
													? "—"
													: shortId(intent.customerId)}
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
									aria-label="Payment intents per page"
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
