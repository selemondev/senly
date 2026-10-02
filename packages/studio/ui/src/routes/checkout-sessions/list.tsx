import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Plus, RefreshCw, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import { checkoutSessionStatusSchema } from "../../../../src/lanes/domain/contract";
import type {
	CheckoutSessionStatus,
	CheckoutSessionSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import {
	formatRelativeTime,
	listTimeTitle,
	shortId,
} from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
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
import { checkoutSessionQueryFromSearch } from "./search";
import type { CheckoutSessionsSearch } from "./search";
import { CheckoutSessionCreateSheet } from "./write";

const route = getRouteApi("/checkout-sessions/");

/** "all" sends no filter; every other key is a status the lane filters on. */
const STATUS_ITEMS: Record<"all" | CheckoutSessionStatus, string> = {
	all: ALL_STATUSES_LABEL,
	...CHECKOUT_SESSION_STATUS_LABELS,
};

/**
 * "in 3 days" while open; "Expired 2 days ago" once past; nothing once
 * completed. A session expired before its `expiresAt` (Studio's Expire action
 * leaves the date in the future) reads "Expired" alone, never "Expired in …".
 */
export const expiresText = (
	session: Pick<CheckoutSessionSummary, "status" | "pastExpiry" | "expiresAt">,
	now: Date,
): string | null => {
	if (session.status === "COMPLETE") return null;
	const relative = formatRelativeTime(session.expiresAt, now);
	if (session.status !== "EXPIRED" && !session.pastExpiry) return relative;
	return new Date(session.expiresAt).getTime() > now.getTime()
		? "Expired"
		: `Expired ${relative}`;
};

const sessionColumns = (
	now: Date,
): ReadonlyArray<DomainColumn<CheckoutSessionSummary>> => [
	{
		id: "id",
		header: "Session",
		kind: "id",
		priority: 1,
		title: (session) => session.id,
		cell: (session) => (
			<Link
				to="/checkout-sessions/$id"
				params={{ id: session.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{shortId(session.id)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (session) => (
			<StatusCell>
				<CheckoutSessionStatusBadge status={session.status} />
				{session.pastExpiry ? (
					<StatusBadge tone="warning">Past expiry</StatusBadge>
				) : null}
			</StatusCell>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (session) => (
			<CustomerCell
				id={session.customerId}
				name={session.customerName}
				email={session.customerEmail}
			/>
		),
	},
	{
		id: "mode",
		header: "Mode",
		kind: "text",
		priority: 3,
		cell: (session) => MODE_LABELS[session.mode],
	},
	{
		id: "paymentIntent",
		header: "Payment intent",
		kind: "id",
		priority: 3,
		cell: (session) =>
			session.paymentIntentId === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<Link
					to="/payment-intents/$id"
					params={{ id: session.paymentIntentId }}
					className="domain-row-link"
					translate="no"
				>
					{shortId(session.paymentIntentId)}
				</Link>
			),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (session) => formatSessionAmount(session),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (session) => <TimeCell iso={session.createdAt} />,
	},
	{
		id: "expires",
		header: "Expires",
		kind: "date",
		priority: 2,
		title: (session) => listTimeTitle(session.expiresAt),
		cell: (session) => {
			const text = expiresText(session, now);
			return text === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				text
			);
		},
	},
];

export const CheckoutSessionsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);
	// The relative expiry reads against the moment the list mounted.
	const columns = useMemo(() => sessionColumns(new Date()), []);

	const query = useMemo(() => checkoutSessionQueryFromSearch(search), [search]);
	const list = useCheckoutSessionList(client, query);

	const setSearch = (patch: Partial<CheckoutSessionsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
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
	const customerLabel = useCustomerLabel(search.customer);
	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: CHECKOUT_SESSION_STATUS_LABELS[search.status],
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("checkout sessions", filters);
	const clearFilters = (): void => {
		setSearch({ status: undefined, customer: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Checkout sessions</h1>
				</div>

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
							aria-label={STATUS_FILTER_LABEL}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">{ALL_STATUSES_LABEL}</SelectItem>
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
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, never hidden, with the reason where a screen reader
						// finds it.
						aria-label={
							handshake.readOnly
								? "Create session — unavailable, this connector is read-only"
								: "Create session"
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Create session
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
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Checkout sessions"
						columns={columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No checkout sessions yet"
									body="Checkout sessions appear here as soon as your app, the API or Studio creates them."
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
						noun="Checkout sessions"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}

			<CheckoutSessionCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
