import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, UserPlus, Users, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { CustomerListRow } from "../../../../src/lanes/domain/contract";
import { EmptyCell, IdCell, MoneyCell, TextCell } from "../../components/cells";
import { ListCountBadge } from "../../components/count-badge";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { FacetFilter } from "../../components/data-table/facet-filter";
import {
	orderParam,
	SORT_ORDER_DEFAULT,
} from "../../components/data-table/search-fields";
import { SortMenu } from "../../components/data-table/sort-menu";
import type { SortState } from "../../components/data-table/sort-menu";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import {
	DomainPager,
	listTotal,
	pagerTotal,
} from "../../components/domain-pager";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { PAYMENT_INTENT_STATUS_TONES } from "../../lib/domain-format";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useCustomerList, useDomainOverview } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { PAYMENT_INTENT_STATUS_LABELS } from "../payment-intents/format";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { useListHotkeys } from "../use-list-hotkeys";

import "../domain.css";
import { useDomainClient } from "./client";
import { DomainErrorPanel } from "./errors";
import { customerName, metadataText } from "./format";
import { customerQueryFromSearch } from "./search";
import type { CustomersSearch } from "./search";
import { CustomerCreateDialog } from "./write";

const route = getRouteApi("/customers/");

const HELD = "held";

const BALANCE_OPTIONS = [{ value: HELD, label: "Has balance" }];

const CUSTOMER_COLUMNS: ReadonlyArray<DomainColumn<CustomerListRow>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		required: true,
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
		id: "externalId",
		header: "External ID",
		kind: "id",
		priority: 2,
		hiddenByDefault: true,
		cell: (customer) => (
			<IdCell value={customer.externalId} subject="external ID" />
		),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 2,
		hiddenByDefault: true,
		cell: (customer) => <TextCell value={customer.phoneNumber} identifier />,
	},
	{
		id: "email",
		header: "Email",
		kind: "text",
		priority: 2,
		cell: (customer) => <TextCell value={customer.email} clip />,
	},
	{
		id: "subscription",
		header: "Subscription",
		kind: "status",
		priority: 1,
		cell: (customer) =>
			customer.subscription === null ? (
				<EmptyCell />
			) : (
				<SubscriptionStatusBadge status={customer.subscription.status} />
			),
	},
	{
		id: "plan",
		header: "Plan",
		kind: "text",
		priority: 2,
		title: (customer) =>
			customer.subscription === null
				? undefined
				: `${customer.subscription.productName ?? "No product"}${
						customer.subscriptionCount > 1
							? ` and ${customer.subscriptionCount - 1} more`
							: ""
					}`,
		cell: (customer) =>
			customer.subscription === null ||
			customer.subscription.productName === null ? (
				<EmptyCell />
			) : (
				<span className="domain-cell__clip">
					{customer.subscription.productName}
					{customer.subscriptionCount > 1
						? ` +${customer.subscriptionCount - 1}`
						: null}
				</span>
			),
	},
	{
		id: "lastPayment",
		header: "Last payment",
		kind: "status",
		priority: 2,
		cell: (customer) =>
			customer.lastPayment === null ? (
				<EmptyCell />
			) : (
				<StatusBadge
					tone={PAYMENT_INTENT_STATUS_TONES[customer.lastPayment.status]}
				>
					{PAYMENT_INTENT_STATUS_LABELS[customer.lastPayment.status]}
				</StatusBadge>
			),
	},
	{
		id: "lastPaid",
		header: "Last paid",
		kind: "datetime",
		priority: 3,
		cell: (customer) =>
			customer.lastPayment === null ? (
				<EmptyCell />
			) : (
				<TimeCell iso={customer.lastPayment.at} />
			),
	},
	{
		id: "totalPaid",
		header: "Total paid",
		kind: "money",
		priority: 3,
		hiddenByDefault: true,
		cell: (customer) =>
			customer.totalPaid.length === 0 ? (
				<EmptyCell />
			) : (
				<span
					style={{
						display: "inline-flex",
						flexDirection: "column",
						gap: "0.1rem",
					}}
				>
					{customer.totalPaid.map((line) => (
						<MoneyCell
							key={line.currency}
							amount={line.amount}
							currency={line.currency}
						/>
					))}
				</span>
			),
	},
	{
		id: "metadata",
		header: "Metadata",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		cell: (customer) => (
			<TextCell value={metadataText(customer.metadata)} clip identifier />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (customer) => (
			<TimeCell iso={customer.createdAt} testClock={customer.testClock} />
		),
	},
	idColumn((customer) => customer.id),
];

export const CustomersListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => customerQueryFromSearch(search), [search]);
	const list = useCustomerList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.customers;

	const setSearch = (patch: Partial<CustomersSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("customers", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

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

	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({
			kind: "term",
			label: "name, email or phone",
			value: committed,
		});
	}
	if (search.balance === HELD) {
		filters.push({ kind: "value", label: "balance", value: "above 0" });
	}
	const filtered = emptyFilterCopy("customers", filters);
	const filteredTotal = listTotal(total, filters.length);
	const headerCount =
		filtered === null
			? total
			: list.isPending
				? undefined
				: pagerTotal(pager, filteredTotal);
	const clearFilters = (): void => {
		box.clear();
		setSearch({ balance: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Customers</h1>
					{overview.error === null ? (
						<ListCountBadge count={headerCount} filtered={filtered !== null} />
					) : null}
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create customer", READ_ONLY_REASON)
								: "Create customer"
						}
						onClick={() => setCreating(true)}
					>
						<UserPlus aria-hidden="true" data-icon="inline-start" />
						Create customer
					</Button>
				</div>
			</div>

			<DataTableToolbar
				search={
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
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
				}
				filters={
					<FacetFilter
						title="Balance"
						options={BALANCE_OPTIONS}
						selected={search.balance === undefined ? [] : [search.balance]}
						onChange={(values) =>
							setSearch({
								balance: values.includes(HELD) ? HELD : undefined,
								...firstPage,
							})
						}
					/>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh customers"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={CUSTOMER_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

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
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(customer) => ({
							open: (
								<Link
									to="/customers/$id"
									params={{ id: customer.id }}
									state={{ from: "list" }}
								/>
							),
							table: "customers",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Users />}
									title="No customers yet"
									body="Customers appear here as soon as the app creates them."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<UserPlus aria-hidden="true" data-icon="inline-start" />
												Create customer
											</Button>
										)
									}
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
						total={filteredTotal}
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
