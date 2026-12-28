import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { BanknoteArrowUp, Plus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { payoutStatusSchema } from "../../../../src/lanes/domain/contract";
import type { PayoutSummary } from "../../../../src/lanes/domain/contract";
import { EmptyCell, IdCell, MoneyCell, TextCell } from "../../components/cells";
import { CreatedBeforeChip } from "../../components/created-before-chip";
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
import {
	FailureReasonCell,
	PayoutCallbackCell,
} from "../../components/payment-record-cells";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { billingCurrencies } from "../../lib/billing-currencies";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatListTime } from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useProviderReport,
	useFacetCounts,
	useListTotal,
	usePayoutList,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { useListHotkeys } from "../use-list-hotkeys";
import { PayoutBalanceStrip } from "./balance";
import { PAYOUT_STATUS_LABELS, PAYOUT_STATUS_TONES } from "./format";
import { payoutQueryFromSearch } from "./search";
import type { PayoutsSearch } from "./search";
import { PayoutSheet } from "./write";

const route = getRouteApi("/payouts/");

const STATUS_OPTIONS = payoutStatusSchema.options.map((status) => ({
	value: status,
	label: PAYOUT_STATUS_LABELS[status],
	tone: PAYOUT_STATUS_TONES[status],
}));

const PAYOUT_COLUMNS: ReadonlyArray<DomainColumn<PayoutSummary>> = [
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		required: true,
		cell: (payout) => (
			<Link
				to="/payouts/$id"
				params={{ id: payout.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<MoneyCell amount={payout.amount} currency={payout.currency} outgoing />
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (payout) => (
			<StatusBadge tone={PAYOUT_STATUS_TONES[payout.status]}>
				{PAYOUT_STATUS_LABELS[payout.status]}
			</StatusBadge>
		),
	},
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 2,
		cell: (payout) => providerLabel(payout.provider),
	},
	{
		id: "reconciliation",
		header: "Reconciliation",
		kind: "status",
		priority: 2,
		cell: (payout) =>
			payout.needsReconciliation ? (
				<StatusBadge tone="warning">Needs review</StatusBadge>
			) : (
				<EmptyCell />
			),
	},
	{
		id: "failureReason",
		header: "Failure reason",
		kind: "text",
		priority: 2,
		cell: (payout) => (
			<FailureReasonCell
				providerCode={payout.providerCode}
				message={payout.failureMessage}
			/>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (payout) => (
			<CustomerCell id={payout.customerId} name={payout.customerName} />
		),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 2,
		cell: (payout) => <TextCell value={payout.phoneNumber} identifier />,
	},
	{
		id: "recipientName",
		header: "Recipient name",
		kind: "text",
		priority: 3,
		cell: (payout) => <TextCell value={payout.receiverName} clip />,
	},
	{
		id: "callback",
		header: "Callback",
		kind: "status",
		priority: 3,
		cell: (payout) => (
			<PayoutCallbackCell
				state={payout.callback}
				pending={payout.status === "PENDING" || payout.status === "PROCESSING"}
			/>
		),
	},
	{
		id: "account",
		header: "Account",
		kind: "text",
		priority: 2,
		cell: (payout) => <TextCell value={payout.account} clip />,
	},
	{
		id: "receipt",
		header: "Receipt",
		kind: "id",
		priority: 3,
		cell: (payout) => (
			<IdCell value={payout.providerReference} subject="receipt" />
		),
	},
	{
		id: "conversationId",
		header: "Reference ID",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (payout) => (
			<IdCell value={payout.conversationId} subject="reference ID" />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		sortable: true,
		cell: (payout) => <TimeCell iso={payout.createdAt} />,
	},
	idColumn((payout) => payout.id),
];

export const PayoutsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const report = useProviderReport(client);
	const { currencies } = billingCurrencies(handshake.apiVersion, []);
	const available = report.isError ? undefined : report.data;
	const routes = available?.payouts;
	const balances =
		available?.balanceApps ??
		(available?.balanceProvider
			? [{ provider: available.balanceProvider }]
			: []);
	const regular =
		routes?.regular.filter((terms) => currencies.includes(terms.currency)) ??
		[];
	const testClock =
		routes?.testClock.filter((terms) => currencies.includes(terms.currency)) ??
		[];
	const createReason = handshake.readOnly
		? READ_ONLY_REASON
		: report.isPending
			? "Checking payout providers…"
			: report.isError
				? "Could not load payout providers"
				: !regular.length && !testClock.length
					? "No payout currency is available"
					: null;
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => payoutQueryFromSearch(search), [search]);
	const list = usePayoutList(client, query);
	const { refresh, refreshing } = useRefresh(() =>
		Promise.all([list.refetch(), report.refetch()]),
	);
	const customerLabel = useCustomerLabel(search.customer);

	const setSearch = (patch: Partial<PayoutsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("payouts", search.columns, (columns) =>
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
		resource: "payouts",
		search: { ref: searchInput, label: "Search payouts" },
		hasRows: list.error === null && rows.length > 0,
		create:
			createReason !== null
				? undefined
				: { label: "Create payout", run: () => setCreating(true) },
	});

	const statusCounts = useFacetCounts(client, "payouts", "status");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.status.map((status) => PAYOUT_STATUS_LABELS[status]),
			),
		});
	}
	if (committed !== "") {
		filters.push({
			kind: "term",
			label: "recipient, customer name or receipt",
			value: committed,
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	if (search.created_before !== undefined) {
		filters.push({
			kind: "value",
			label: "created before",
			value: formatListTime(search.created_before),
		});
	}
	const filtered = emptyFilterCopy("payouts", filters);
	const total = listTotal(
		useListTotal(client, "payouts", filtered === null),
		filters.length,
		[{ counts: statusCounts, selected: search.status }],
	);
	const clearFilters = (): void => {
		box.clear();
		setSearch({
			status: undefined,
			customer: undefined,
			created_before: undefined,
			...firstPage,
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Payouts</h1>
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						title={createReason ?? undefined}
						disabled={createReason !== null}
						focusableWhenDisabled
						aria-label={
							createReason
								? disabledActionLabel("Create payout", createReason)
								: "Create payout"
						}
						onClick={() => setCreating(true)}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						Create payout
					</Button>
				</div>
			</div>

			{balances.map((balance) => (
				<PayoutBalanceStrip
					key={balance.provider}
					route={balance}
					name={
						available?.providers.find(
							(provider) => provider.adapterId === balance.provider,
						)?.name
					}
				/>
			))}
			<DataTableToolbar
				search={
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search recipient, name or receipt"
							aria-label="Search payouts by recipient, customer name or receipt"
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
						title="Status"
						options={STATUS_OPTIONS}
						counts={statusCounts}
						selected={search.status ?? []}
						onChange={(values) => {
							const parsed = payoutStatusSchema.array().safeParse(values);
							setSearch({
								status:
									parsed.success && parsed.data.length > 0
										? parsed.data
										: undefined,
								...firstPage,
							});
						}}
					/>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh payouts"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={PAYOUT_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

			{(search.customer !== undefined && customerLabel !== null) ||
			search.created_before !== undefined ? (
				<div className="domain-chip-group">
					{search.customer !== undefined && customerLabel !== null ? (
						<div className="domain-chip-group domain-chip-group--filter">
							<Badge
								variant="outline"
								className="domain-chip"
								title={search.customer}
							>
								<span className="domain-chip__value domain-chip__value--name">
									customer <span translate="no">{customerLabel}</span>
								</span>
							</Badge>
							<Button
								variant="ghost"
								size="icon-xs"
								aria-label="Clear customer filter"
								onClick={() => setSearch({ customer: undefined, ...firstPage })}
							>
								<X aria-hidden="true" />
							</Button>
						</div>
					) : null}
					{search.created_before === undefined ? null : (
						<CreatedBeforeChip
							iso={search.created_before}
							onClear={() =>
								setSearch({ created_before: undefined, ...firstPage })
							}
						/>
					)}
				</div>
			) : null}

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
						label="Payouts"
						columns={PAYOUT_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(payout) => ({
							open: (
								<Link
									to="/payouts/$id"
									params={{ id: payout.id }}
									state={{ from: "list" }}
								/>
							),
							table: "payouts",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<BanknoteArrowUp />}
									title="No payouts yet"
									body="Each payout lists its amount, status, account, customer, recipient and receipt."
									action={
										createReason !== null ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<Plus aria-hidden="true" data-icon="inline-start" />
												Create payout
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

			<PayoutSheet
				regular={regular}
				balances={balances}
				providers={report.data?.providers ?? []}
				testClock={testClock}
				open={creating && createReason === null}
				onOpenChange={setCreating}
			/>
		</div>
	);
};
