import { Button } from "@senly/ui/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import type { LedgerFindingSummary } from "../../../../src/lanes/domain/contract";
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
import { useLedgerFindingList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import {
	LEDGER_FINDING_SEVERITY_LABELS,
	LEDGER_FINDING_SEVERITY_TONES,
	ledgerFindingQueryFromSearch,
} from "./search";
import type { LedgerFindingsSearch } from "./search";

const route = getRouteApi("/ledger-findings/");

const evidenceText = (finding: LedgerFindingSummary): string =>
	JSON.stringify(finding.evidence);

const FINDING_COLUMNS: ReadonlyArray<DomainColumn<LedgerFindingSummary>> = [
	idColumn((finding) => finding.id),
	{
		id: "detected",
		header: "Detected",
		kind: "datetime",
		priority: 1,
		cell: (finding) => (
			<Link
				to="/ledger-findings/$id"
				params={{ id: finding.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<TimeCell iso={finding.detectedAt} />
			</Link>
		),
	},
	{
		id: "invariant",
		header: "Invariant",
		kind: "id",
		priority: 1,
		title: (finding) => finding.invariant,
		cell: (finding) => (
			<span className="domain-cell__clip" translate="no">
				{finding.invariant}
			</span>
		),
	},
	{
		id: "severity",
		header: "Severity",
		kind: "status",
		priority: 1,
		cell: (finding) => (
			<StatusCell>
				<StatusBadge tone={LEDGER_FINDING_SEVERITY_TONES[finding.severity]}>
					{LEDGER_FINDING_SEVERITY_LABELS[finding.severity]}
				</StatusBadge>
			</StatusCell>
		),
	},
	{
		id: "detail",
		header: "Finding",
		kind: "text",
		priority: 2,
		title: (finding) => finding.detail,
		cell: (finding) => (
			<span className="domain-cell__clip">{finding.detail}</span>
		),
	},
	{
		id: "evidence",
		header: "Evidence",
		kind: "id",
		priority: 3,
		title: evidenceText,
		cell: (finding) => (
			<span className="domain-cell__clip" translate="no">
				{evidenceText(finding)}
			</span>
		),
	},
	{
		id: "lastSeen",
		header: "Last seen",
		kind: "datetime",
		priority: 2,
		cell: (finding) => <TimeCell iso={finding.lastSeenAt} />,
	},
];

export const LedgerFindingsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => ledgerFindingQueryFromSearch(search), [search]);
	const list = useLedgerFindingList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<LedgerFindingsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Ledger findings</h1>
				</div>

				<div className="domain-list__tools">
					<Button
						variant="ghost"
						size="icon"
						aria-label="Refresh ledger findings"
						pending={refreshing}
						onClick={refresh}
					>
						<RefreshCw aria-hidden="true" />
					</Button>
				</div>
			</div>

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				/>
			) : (
				<>
					<DomainListTable
						label="Ledger findings"
						columns={FINDING_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						empty={
							<DomainEmpty
								title="No open findings"
								body="Each open finding lists the invariant it breaks, its severity and its evidence."
							/>
						}
					/>
					<DomainPager
						pager={pager}
						limit={search.limit}
						noun="Findings"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
