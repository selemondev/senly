import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, UserPlus, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { CustomerListRow } from "../../../../src/lanes/domain/contract";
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
import { formatMoney } from "../../lib/domain-format";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useCustomerList, useDomainOverview } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useConnection } from "../../shell/connection";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { useListHotkeys } from "../use-list-hotkeys";

import "../domain.css";
import { useDomainClient } from "./client";
import { DomainErrorPanel } from "./errors";
import { customerName } from "./format";
import { customerQueryFromSearch } from "./search";
import type { CustomersSearch } from "./search";
import { CustomerCreateDialog } from "./write";

const route = getRouteApi("/customers/");

const COUNT = new Intl.NumberFormat();

const empty = <span className="domain-cell__empty">—</span>;

const CUSTOMER_COLUMNS: ReadonlyArray<DomainColumn<CustomerListRow>> = [
	idColumn((customer) => customer.id),
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		title: (customer) => customerName(customer),
		cell: (customer) => (
			<Link
				to="/customers/$id"
				params={{ id: customer.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{customerName(customer)}
			</Link>
		),
	},
	{
		id: "subscription",
		header: "Subscription",
		kind: "status",
		priority: 1,
		cell: (customer) =>
			customer.subscription === null ? (
				empty
			) : (
				<StatusCell>
					<SubscriptionStatusBadge status={customer.subscription.status} />
				</StatusCell>
			),
	},
	{
		id: "plan",
		header: "Plan",
		kind: "text",
		priority: 2,
		title: (customer) => customer.subscription?.productName ?? undefined,
		cell: (customer) =>
			customer.subscription === null ||
			customer.subscription.productName === null ? (
				empty
			) : (
				<span className="domain-cell__clip">
					{customer.subscription.productName}
				</span>
			),
	},
	{
		id: "email",
		header: "Email",
		kind: "text",
		priority: 2,
		title: (customer) => customer.email ?? undefined,
		cell: (customer) =>
			customer.email === null || customer.email === "" ? (
				empty
			) : (
				<span className="domain-cell__clip domain-cell__clip--medium">
					{customer.email}
				</span>
			),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 3,
		cell: (customer) =>
			customer.phoneNumber === null || customer.phoneNumber === "" ? (
				empty
			) : (
				<span translate="no">{customer.phoneNumber}</span>
			),
	},
	{
		id: "externalId",
		header: "External ID",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		title: (customer) => customer.externalId ?? undefined,
		cell: (customer) =>
			customer.externalId === null || customer.externalId === "" ? (
				empty
			) : (
				<span translate="no">{customer.externalId}</span>
			),
	},
	{
		id: "totalPaid",
		header: "Total paid",
		kind: "money",
		priority: 2,
		cell: (customer) =>
			customer.totalPaid.amount === 0
				? empty
				: formatMoney(customer.totalPaid.amount, customer.totalPaid.currency),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (customer) => <TimeCell iso={customer.createdAt} />,
	},
];

export const CustomersListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => customerQueryFromSearch(search), [search]);
	const list = useCustomerList(client, query);
	// The overview already caches the total, so the cursor-paged list never counts the table.
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.customers;

	const setSearch = (patch: Partial<CustomersSearch>): void => {
		// `replace` so paging does not fill history the back button must walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Untrimmed, so typing a space between words survives; a new term resets the cursor to page one.
	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The box runs ahead of the fetch, so the empty state names the trimmed term the lane answered.
	const committed = (search.q ?? "").trim();

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "customers",
		search: { ref: searchInput, label: "Search customers" },
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create customer", run: () => setCreating(true) },
	});

	const filters: ListFilter[] =
		committed === ""
			? []
			: [{ kind: "term", label: "name, email or phone", value: committed }];
	const filtered = emptyFilterCopy("customers", filters);
	const clearFilters = box.clear;

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Customers</h1>
					{total === undefined ? null : (
						<Badge variant="secondary">{COUNT.format(total)}</Badge>
					)}
				</div>

				<div className="domain-list__tools">
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search name, email or phone"
							aria-label="Search customers by name, email or phone"
							autoComplete="off"
							spellCheck={false}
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

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, not hidden, so the reason reaches screen readers instead of a tooltip.
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create customer", READ_ONLY_REASON)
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
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Customers"
						columns={CUSTOMER_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No customers yet"
									body="Customers appear here as soon as the app creates them."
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
						noun="Customers"
						total={committed === "" ? total : undefined}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
			<CustomerCreateDialog open={creating} onOpenChange={setCreating} />
		</div>
	);
};
