import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Plus, RefreshCw, Search, Wallet, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { paymentMethodStateSchema } from "../../../../src/lanes/domain/contract";
import type { PaymentMethodSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { EmptyCell } from "../../components/cells";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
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
import { DomainPager, listTotal } from "../../components/domain-pager";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { sentenceCase } from "../../lib/domain-labels";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useFacetCounts,
	useListTotal,
	usePaymentMethodList,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { paymentMethodQueryFromSearch } from "./search";
import type { PaymentMethodsSearch } from "./search";
import {
	DefaultBadge,
	PAYMENT_METHOD_STATE_FILTER_LABELS,
	PAYMENT_METHOD_STATE_TONES,
	PaymentMethodStateBadge,
	paymentMethodProviderLabel,
} from "./state";
import { PaymentMethodCreateSheet } from "./write";

import "../domain.css";
import "./payment-methods.css";

const route = getRouteApi("/payment-methods/");

const STATE_OPTIONS = paymentMethodStateSchema.options.map((state) => ({
	value: state,
	label: PAYMENT_METHOD_STATE_FILTER_LABELS[state],
	tone: PAYMENT_METHOD_STATE_TONES[state],
}));

const CREATE_LABEL = "Add payment method";

const PAYMENT_METHOD_COLUMNS: ReadonlyArray<
	DomainColumn<PaymentMethodSummary>
> = [
	{
		id: "phoneNumber",
		header: "Identifier",
		kind: "id",
		priority: 1,
		required: true,
		title: (method) =>
			method.state === "default"
				? `${method.phoneNumber} · Default payment method`
				: method.phoneNumber,
		cell: (method) => (
			<Link
				to="/payment-methods/$id"
				params={{ id: method.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				<span className="domain-cell__clip">{method.phoneNumber}</span>
			</Link>
		),
	},
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 1,
		cell: (method) => sentenceCase(method.payerType),
	},
	{
		id: "network",
		header: "Network",
		kind: "text",
		priority: 1,
		cell: (method) =>
			method.network === null ? (
				<EmptyCell />
			) : (
				<span translate="no">{method.network}</span>
			),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (method) => <PaymentMethodStateBadge state={method.state} />,
	},
	{
		id: "default",
		header: "Default",
		kind: "status",
		priority: 2,
		cell: (method) =>
			method.state === "default" ? <DefaultBadge /> : <EmptyCell />,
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
		id: "lastUsed",
		header: "Last used",
		kind: "datetime",
		priority: 3,
		cell: (method) =>
			method.lastUsedAt === null ? (
				<EmptyCell />
			) : (
				<TimeCell iso={method.lastUsedAt} />
			),
	},
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		cell: (method) => paymentMethodProviderLabel(method.provider),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		sortable: true,
		cell: (method) => <TimeCell iso={method.createdAt} />,
	},
	idColumn((method) => method.id),
];

export const PaymentMethodsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => paymentMethodQueryFromSearch(search), [search]);
	const list = usePaymentMethodList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<PaymentMethodsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"payment-methods",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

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

	const stateCounts = useFacetCounts(client, "payment_methods", "state");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({ kind: "term", label: "phone", value: committed });
	}
	if (search.state !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.state.map((state) => PAYMENT_METHOD_STATE_FILTER_LABELS[state]),
			),
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("payment methods", filters);
	const total = listTotal(
		useListTotal(client, "payment_methods", filtered === null),
		filters.length,
		[{ counts: stateCounts, selected: search.state }],
	);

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
						aria-label={
							handshake.readOnly
								? disabledActionLabel(CREATE_LABEL, READ_ONLY_REASON)
								: CREATE_LABEL
						}
						onClick={() => setCreating(true)}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						{CREATE_LABEL}
					</Button>
				</div>
			</div>

			<DataTableToolbar
				search={
					<InputGroup className="domain-search payment-method-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search phone"
							aria-label="Search phone"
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
					<>
						<FacetFilter
							title="Status"
							options={STATE_OPTIONS}
							counts={stateCounts}
							selected={search.state ?? []}
							onChange={(values) => {
								const parsed = paymentMethodStateSchema
									.array()
									.safeParse(values);
								setSearch({
									state:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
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
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh payment methods"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={PAYMENT_METHOD_COLUMNS}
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
						label="Payment methods"
						columns={PAYMENT_METHOD_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(method) => ({
							open: (
								<Link
									to="/payment-methods/$id"
									params={{ id: method.id }}
									state={{ from: "list" }}
								/>
							),
							table: "payment_methods",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Wallet />}
									title="No payment methods yet"
									body="Payment methods appear here when the app adds one to a customer."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<Plus aria-hidden="true" data-icon="inline-start" />
												{CREATE_LABEL}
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
						total={total}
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
