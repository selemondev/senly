import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Skeleton } from "@senly/ui/skeleton";
import { RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import { INFLOW_RECONCILIATION_DEFAULT_DAYS } from "../../../../src/lanes/domain/contract";
import type {
	InflowReconciliation,
	InflowReconciliationRowView,
} from "../../../../src/lanes/domain/contract";
import { EmptyCell } from "../../components/cells";
import type { DomainColumn } from "../../components/domain-columns";
import { DomainEmpty } from "../../components/domain-list-table";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { formatMoney } from "../../lib/domain-format";
import { useInflowReconciliation } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";

export type ReconciliationFilter = "all" | "differences" | "suspense";

const FILTER_ITEMS: Record<ReconciliationFilter, string> = {
	all: "All rows",
	differences: "Differences only",
	suspense: "With suspense",
};

const isReconciliationFilter = (
	value: unknown,
): value is ReconciliationFilter =>
	value === "all" || value === "differences" || value === "suspense";

export type InflowReconciliationSummary = {
	rowCount: number;
	differenceRowCount: number;
	suspenseReceiptCount: number;
	oldestSuspenseAt: string | null;
};

export const summarizeInflowReconciliation = (
	rows: ReadonlyArray<InflowReconciliationRowView>,
): InflowReconciliationSummary => {
	let differenceRowCount = 0;
	let suspenseReceiptCount = 0;
	let oldestSuspenseAt: string | null = null;
	for (const row of rows) {
		if (row.difference !== 0) differenceRowCount += 1;
		suspenseReceiptCount += row.receipts.suspense.count;
		const oldest = row.receipts.suspense.oldestOccurredAt;
		if (
			oldest !== null &&
			(oldestSuspenseAt === null || oldest < oldestSuspenseAt)
		) {
			oldestSuspenseAt = oldest;
		}
	}
	return {
		rowCount: rows.length,
		differenceRowCount,
		suspenseReceiptCount,
		oldestSuspenseAt,
	};
};

export const filterInflowRows = (
	rows: ReadonlyArray<InflowReconciliationRowView>,
	filter: ReconciliationFilter,
): InflowReconciliationRowView[] => {
	if (filter === "differences") {
		return rows.filter((row) => row.difference !== 0);
	}
	if (filter === "suspense") {
		return rows.filter((row) => row.receipts.suspense.count > 0);
	}
	return [...rows];
};

type ReconciliationTableRow = InflowReconciliationRowView & {
	id: string;
};

const closedRangeLabel = (report: InflowReconciliation): string => {
	const fromDay = report.from.slice(0, 10);
	const toMs = Date.parse(report.to);
	const lastClosedDay = Number.isFinite(toMs)
		? new Date(toMs - 86_400_000).toISOString().slice(0, 10)
		: report.to.slice(0, 10);
	return `Last ${report.days} closed UTC days (${fromDay} to ${lastClosedDay})`;
};

const INFLOW_COLUMNS: ReadonlyArray<DomainColumn<ReconciliationTableRow>> = [
	{
		id: "day",
		header: "UTC day",
		kind: "id",
		priority: 1,
		cell: (row) => <span translate="no">{row.day}</span>,
	},
	{
		id: "network",
		header: "Network",
		kind: "text",
		priority: 1,
		cell: (row) => (
			<div className="reconciliation__cell">
				<span>{row.networkName ?? row.network}</span>
				<span className="domain-cell--muted" translate="no">
					{row.provider}
				</span>
			</div>
		),
	},
	{
		id: "settled",
		header: "Settled",
		kind: "money",
		priority: 1,
		cell: (row) => (
			<span translate="no">{formatMoney(row.settled, row.currency)}</span>
		),
	},
	{
		id: "clearingDebits",
		header: "Clearing debits",
		kind: "money",
		priority: 1,
		cell: (row) => (
			<span translate="no">
				{formatMoney(row.clearingDebits, row.currency)}
			</span>
		),
	},
	{
		id: "difference",
		header: "Difference",
		kind: "money",
		priority: 1,
		cell: (row) => (
			<div className="reconciliation__cell">
				<StatusBadge tone={row.difference === 0 ? "positive" : "negative"}>
					<span translate="no">
						{formatMoney(row.difference, row.currency)}
					</span>
				</StatusBadge>
				{row.difference !== 0 && row.entryIds.length > 0 ? (
					<span className="domain-cell--muted" translate="no">
						{`Entries: ${row.entryIds.join(", ")}`}
					</span>
				) : null}
				{row.difference !== 0 && row.receiptIds.length > 0 ? (
					<span className="domain-cell--muted" translate="no">
						{`Receipts: ${row.receiptIds.join(", ")}`}
					</span>
				) : null}
			</div>
		),
	},
	{
		id: "asset",
		header: "Asset",
		kind: "id",
		priority: 2,
		cell: (row) => (
			<div className="reconciliation__cell">
				<span translate="no">{row.currency}</span>
				{row.assetId === row.currency ? null : (
					<span
						className="domain-cell--muted domain-cell__clip"
						title={row.assetId}
						translate="no"
					>
						{row.assetId}
					</span>
				)}
			</div>
		),
	},
	{
		id: "receipts",
		header: "Receipts",
		kind: "text",
		priority: 2,
		cell: (row) => (
			<span className="domain-cell--muted" translate="no">
				{`${row.receipts.settled.count} settled · ${row.receipts.suspense.count} suspense · ${row.receipts.ignored.count} ignored · ${row.receipts.dropped.count} dropped`}
			</span>
		),
	},
	{
		id: "oldestSuspense",
		header: "Oldest suspense",
		kind: "datetime",
		priority: 3,
		cell: (row) =>
			row.receipts.suspense.oldestOccurredAt === null ? (
				<EmptyCell />
			) : (
				<TimeCell iso={row.receipts.suspense.oldestOccurredAt} />
			),
	},
];

export const InflowReconciliationContent = ({
	report,
	filter,
	busy = false,
}: {
	report: InflowReconciliation;
	filter: ReconciliationFilter;
	busy?: boolean;
}): ReactElement => {
	const summary = useMemo(
		() => summarizeInflowReconciliation(report.rows),
		[report.rows],
	);
	const visibleRows = useMemo<ReconciliationTableRow[]>(
		() =>
			filterInflowRows(report.rows, filter).map((row) => ({
				...row,
				id: `${row.day}:${row.provider}:${row.network}:${row.assetId}:${row.currency}`,
			})),
		[report.rows, filter],
	);

	return (
		<div className="reconciliation">
			<div className="reconciliation__summary">
				<Card className="domain-card" data-testid="reconciliation-status-card">
					<div className="domain-related__head">
						<h2 className="domain-card__title">Status</h2>
						<StatusBadge
							tone={summary.differenceRowCount === 0 ? "positive" : "negative"}
						>
							{summary.differenceRowCount === 0
								? "Balanced"
								: `${summary.differenceRowCount} ${summary.differenceRowCount === 1 ? "difference" : "differences"}`}
						</StatusBadge>
					</div>
					<p className="domain-cell--muted">{closedRangeLabel(report)}</p>
				</Card>

				<Card className="domain-card" data-testid="reconciliation-rows-card">
					<div className="domain-related__head">
						<h2 className="domain-card__title">Closed day rows</h2>
						<Badge variant="secondary" translate="no">
							{summary.rowCount}
						</Badge>
					</div>
					<p className="domain-cell--muted">
						One row per provider, network, asset, currency, and closed UTC day.
					</p>
				</Card>

				<Card
					className="domain-card"
					data-testid="reconciliation-suspense-card"
				>
					<div className="domain-related__head">
						<h2 className="domain-card__title">Suspense receipts</h2>
						<StatusBadge
							tone={summary.suspenseReceiptCount === 0 ? "neutral" : "warning"}
						>
							{summary.suspenseReceiptCount}
						</StatusBadge>
					</div>
					{summary.oldestSuspenseAt === null ? (
						<p className="domain-cell--muted">
							No receipts waiting in suspense across these closed days.
						</p>
					) : (
						<p className="domain-cell--muted">
							Oldest: <TimeCell iso={summary.oldestSuspenseAt} />
						</p>
					)}
				</Card>
			</div>

			{report.rows.length === 0 ? (
				<DomainEmpty
					title="No closed-day inflows yet"
					body={`Settled receipts and clearing entries over the last ${report.days} closed UTC days appear here.`}
				/>
			) : (
				<RelatedCard
					title="Daily inflows vs. clearing debits"
					columns={INFLOW_COLUMNS}
					rows={visibleRows}
					empty={
						filter === "differences"
							? "No inflow differences across the last 30 closed UTC days."
							: "No rows match this filter."
					}
					busy={busy}
				/>
			)}
		</div>
	);
};

export const ReconciliationPage = (): ReactElement => {
	const client = useDomainClient();
	const [filter, setFilter] = useState<ReconciliationFilter>("all");
	const query = useMemo(
		() => ({ days: INFLOW_RECONCILIATION_DEFAULT_DAYS }),
		[],
	);
	const inflows = useInflowReconciliation(client, query);
	const { refresh, refreshing } = useRefresh(async () => {
		await inflows.refetch();
	});

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Reconciliation</h1>
				</div>
				<div className="domain-list__tools">
					<Select
						items={FILTER_ITEMS}
						value={filter}
						onValueChange={(next) => {
							if (isReconciliationFilter(next)) setFilter(next);
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter reconciliation rows"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">{FILTER_ITEMS.all}</SelectItem>
							<SelectItem value="differences">
								{FILTER_ITEMS.differences}
							</SelectItem>
							<SelectItem value="suspense">{FILTER_ITEMS.suspense}</SelectItem>
						</SelectContent>
					</Select>
					<Button
						variant="ghost"
						size="icon"
						aria-label="Refresh reconciliation"
						pending={refreshing}
						onClick={refresh}
					>
						<RefreshCw aria-hidden="true" />
					</Button>
				</div>
			</div>

			{inflows.error !== null ? (
				<DomainErrorPanel
					error={inflows.error}
					showBack={false}
					onRetry={() => void inflows.refetch()}
				/>
			) : inflows.data === undefined ? (
				<Card className="domain-card" aria-busy="true">
					<div className="domain-skeleton-rows" aria-hidden="true">
						<Skeleton className="domain-line domain-line--row" />
						<Skeleton className="domain-line domain-line--row" />
					</div>
				</Card>
			) : (
				<InflowReconciliationContent
					report={inflows.data}
					filter={filter}
					busy={inflows.isFetching}
				/>
			)}
		</div>
	);
};
