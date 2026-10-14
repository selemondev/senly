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
import { getRouteApi, Link } from "@tanstack/react-router";
import { Plus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { paymentMethodStateSchema } from "../../../../src/lanes/domain/contract";
import type { PaymentMethodSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { STATUS_FILTER_LABEL } from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { usePaymentMethodList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { paymentMethodQueryFromSearch } from "./search";
import type { PaymentMethodsSearch } from "./search";
import {
	ALL_LIVE_LABEL,
	DefaultBadge,
	PAYMENT_METHOD_STATE_FILTER_LABELS,
	PaymentMethodStateBadge,
	paymentMethodProviderLabel,
} from "./state";
import { PaymentMethodCreateSheet } from "./write";

import "../domain.css";
import "./payment-methods.css";

const route = getRouteApi("/payment-methods/");

/** A filter's "no filter" option — a Select needs a non-empty value. */
const ALL = "__all";

const STATE_ITEMS: Record<string, string> = {
	[ALL]: ALL_LIVE_LABEL,
	...PAYMENT_METHOD_STATE_FILTER_LABELS,
};

const CREATE_LABEL = "Add payment method";

const empty = <span className="domain-cell__empty">—</span>;

const PAYMENT_METHOD_COLUMNS: ReadonlyArray<
	DomainColumn<PaymentMethodSummary>
> = [
	idColumn((method) => method.id),
	{
		id: "phoneNumber",
		header: "Phone number",
		kind: "id",
		priority: 1,
		title: (method) =>
			method.state === "default"
				? `${method.phoneNumber} · Default payment method`
				: method.phoneNumber,
		cell: (method) => (
			<span className="domain-cell__label">
				<Link
					to="/payment-methods/$id"
					params={{ id: method.id }}
					state={{ from: "list" }}
					className="domain-rows__link"
					translate="no"
				>
					<span className="domain-cell__clip">{method.phoneNumber}</span>
				</Link>
				{method.state === "default" ? (
					<DefaultBadge className="payment-method-default-badge" />
				) : null}
			</span>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (method) => (
			<StatusCell>
				<PaymentMethodStateBadge state={method.state} />
			</StatusCell>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (method) => (
			<CustomerCell id={method.customerId} name={method.customerName} />
		),
	},
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 3,
		cell: (method) => paymentMethodProviderLabel(method.provider),
	},
	{
		id: "lastUsed",
		header: "Last used",
		kind: "datetime",
		priority: 3,
		cell: (method) =>
			method.lastUsedAt === null ? empty : <TimeCell iso={method.lastUsedAt} />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (method) => <TimeCell iso={method.createdAt} />,
	},
];

export const PaymentMethodsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => paymentMethodQueryFromSearch(search), [search]);
	const list = usePaymentMethodList(client, query);

	const setSearch = (patch: Partial<PaymentMethodsSearch>): void => {
		// `replace` so paging does not fill history the back button must walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Untrimmed, so typing a space survives; a new term resets the cursor to page one.
	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The box runs ahead of the fetch, so the empty state names the term the lane answered.
	const committed = (search.q ?? "").trim();
	const customerLabel = useCustomerLabel(search.customer);

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "payment_methods",
		search: { ref: searchInput, label: "Search payment methods" },
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: CREATE_LABEL, run: () => setCreating(true) },
	});

	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({ kind: "term", label: "phone number", value: committed });
	}
	if (search.state !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: PAYMENT_METHOD_STATE_FILTER_LABELS[search.state],
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("payment methods", filters);

	const clearFilters = (): void => {
		box.clear();
		setSearch({ state: undefined, customer: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Payment methods</h1>
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, not hidden, so the reason reaches screen readers instead of a tooltip.
						aria-label={
							handshake.readOnly
								? disabledActionLabel(CREATE_LABEL, READ_ONLY_REASON)
								: CREATE_LABEL
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						{CREATE_LABEL}
					</Button>
				</div>

				<div className="domain-list__tools">
					<InputGroup className="domain-search payment-method-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search phone number"
							aria-label="Search phone number"
							aria-keyshortcuts="/"
							autoComplete="off"
							spellCheck={false}
							translate="no"
							inputMode="tel"
							maxLength={100}
							onChange={(event) => box.change(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") box.submit();
							}}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{box.term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear search"
									onClick={() => {
										box.clear();
										// The button leaves with the term, so focus returns to the box.
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
					<Select
						items={STATE_ITEMS}
						value={search.state ?? ALL}
						onValueChange={(next: unknown) => {
							const parsed = paymentMethodStateSchema.safeParse(next);
							setSearch({
								state: parsed.success ? parsed.data : undefined,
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
							<SelectItem value={ALL}>{ALL_LIVE_LABEL}</SelectItem>
							{paymentMethodStateSchema.options.map((state) => (
								<SelectItem key={state} value={state}>
									{PAYMENT_METHOD_STATE_FILTER_LABELS[state]}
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
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Payment methods"
						columns={PAYMENT_METHOD_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No payment methods yet"
									body="Payment methods appear here when the app adds an M-Pesa number to a customer."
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
						noun="Payment methods"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
			<PaymentMethodCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
