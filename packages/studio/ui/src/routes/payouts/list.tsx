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

import { payoutStatusSchema } from "../../../../src/lanes/domain/contract";
import type { PayoutSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { usePayoutList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { PayoutBalanceStrip } from "./balance";
import {
	PAYOUT_STATUS_LABELS,
	PAYOUT_STATUS_TONES,
	payoutAmount,
} from "./format";
import { payoutQueryFromSearch } from "./search";
import type { PayoutsSearch } from "./search";
import { PayoutSheet } from "./write";

const route = getRouteApi("/payouts/");

const ALL = "__all";

const STATUS_ITEMS: Record<string, string> = {
	[ALL]: ALL_STATUSES_LABEL,
	...PAYOUT_STATUS_LABELS,
};

const muted = <span className="domain-cell--muted">—</span>;

const PAYOUT_COLUMNS: ReadonlyArray<DomainColumn<PayoutSummary>> = [
	idColumn((payout) => payout.id),
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (payout) => (
			<Link
				to="/payouts/$id"
				params={{ id: payout.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{payoutAmount(payout)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (payout) => (
			<StatusCell
				note={payout.needsReconciliation ? "Needs reconciliation" : undefined}
			>
				<StatusBadge tone={PAYOUT_STATUS_TONES[payout.status]}>
					{PAYOUT_STATUS_LABELS[payout.status]}
				</StatusBadge>
			</StatusCell>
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
		header: "Recipient phone",
		kind: "text",
		priority: 2,
		title: (payout) => payout.receiverName ?? undefined,
		cell: (payout) => <span translate="no">{payout.phoneNumber}</span>,
	},
	{
		id: "receipt",
		header: "Receipt",
		kind: "id",
		priority: 3,
		title: (payout) => payout.providerReference ?? undefined,
		cell: (payout) =>
			payout.providerReference === null ? (
				muted
			) : (
				<span translate="no">{payout.providerReference}</span>
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (payout) => <TimeCell iso={payout.createdAt} />,
	},
];

export const PayoutsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => payoutQueryFromSearch(search), [search]);
	const list = usePayoutList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const customerLabel = useCustomerLabel(search.customer);

	const setSearch = (patch: Partial<PayoutsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "payouts",
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create payout", run: () => setCreating(true) },
	});

	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: PAYOUT_STATUS_LABELS[search.status],
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("payouts", filters);
	const clearFilters = (): void =>
		setSearch({ status: undefined, customer: undefined, ...firstPage });

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Payouts</h1>
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create payout", READ_ONLY_REASON)
								: "Create payout"
						}
						onClick={() => setCreating(true)}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						Create payout
					</Button>
				</div>

				<div className="domain-list__tools">
					<Select
						items={STATUS_ITEMS}
						value={search.status ?? ALL}
						onValueChange={(next: unknown) => {
							const parsed = payoutStatusSchema.safeParse(next);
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
							<SelectItem value={ALL}>{ALL_STATUSES_LABEL}</SelectItem>
							{payoutStatusSchema.options.map((status) => (
								<SelectItem key={status} value={status}>
									{PAYOUT_STATUS_LABELS[status]}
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
								size="icon-xs"
								aria-label="Clear customer filter"
								onClick={() => setSearch({ customer: undefined, ...firstPage })}
							>
								<X aria-hidden="true" />
							</Button>
						)}
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh payouts"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
				</div>
			</div>

			<PayoutBalanceStrip />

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
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No payouts yet"
									body="Create a payout to send M-PESA money to a customer's phone number. A new payout stays pending until it is processed."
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
						noun="Payouts"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}

			<PayoutSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
