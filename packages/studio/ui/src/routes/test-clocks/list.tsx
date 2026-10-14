import { Button } from "@senly/ui/button";
import { Link } from "@tanstack/react-router";
import { Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../../src/lanes/domain/contract";
import type {
	TestClockListRow,
	TestClockStatus,
} from "../../../../src/lanes/domain/contract";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { DomainLaneError } from "../../lib/domain-client";
import type { StatusTone } from "../../lib/domain-format";
import { useTestClockList } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { TestClockCreateSheet } from "./write";

const COUNT = new Intl.NumberFormat();

const STATUS: Record<TestClockStatus, { label: string; tone: StatusTone }> = {
	READY: { label: "Ready", tone: "positive" },
	ADVANCING: { label: "Advancing", tone: "warning" },
	FAILED: { label: "Failed", tone: "negative" },
};

export const TestClockStatusBadge = ({
	status,
}: {
	status: TestClockStatus;
}): ReactElement => (
	<StatusBadge tone={STATUS[status].tone}>{STATUS[status].label}</StatusBadge>
);

const COLUMNS: ReadonlyArray<DomainColumn<TestClockListRow>> = [
	idColumn((clock) => clock.id),
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		cell: (clock) => (
			<Link
				to="/test-clocks/$id"
				params={{ id: clock.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{clock.name}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (clock) => (
			<StatusCell>
				<TestClockStatusBadge status={clock.status} />
			</StatusCell>
		),
	},
	{
		id: "time",
		header: "Clock time",
		kind: "datetime",
		priority: 2,
		cell: (clock) => <TimeCell iso={clock.frozenTime} />,
	},
	{
		id: "customers",
		header: "Customers",
		kind: "count",
		priority: 2,
		cell: (clock) => COUNT.format(clock.customerCount),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (clock) => <TimeCell iso={clock.createdAt} />,
	},
];

// The API pages forward only and an app keeps few clocks, so one page of the maximum is the whole list in practice.
const QUERY = { limit: DOMAIN_LIST_LIMIT_MAX };

const OFF_REASON = "test clocks are off";

export const TestClocksListPage = (): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);
	const list = useTestClockList(client, QUERY);
	const rows = list.data?.data ?? [];
	// Turned off in the app, so no retry or create here can succeed.
	const off =
		list.error instanceof DomainLaneError &&
		list.error.code === "test_clocks_disabled";
	const createBlocked = handshake.readOnly
		? READ_ONLY_REASON
		: off
			? OFF_REASON
			: null;
	const rowsRef = useListHotkeys({
		resource: "test_clocks",
		hasRows: list.error === null && rows.length > 0,
		create:
			createBlocked === null
				? { label: "Create test clock", run: () => setCreating(true) }
				: undefined,
	});

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Test clocks</h1>
				</div>

				{off ? null : (
					<div className="domain-list__tools">
						<div className="domain-list__group">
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
				)}

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={createBlocked !== null}
						focusableWhenDisabled
						aria-label={
							createBlocked === null
								? "Create test clock"
								: disabledActionLabel("Create test clock", createBlocked)
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Create test clock
					</Button>
				</div>
			</div>

			{off ? (
				<DomainEmpty
					title="Test clocks are off"
					body="The app turns test clocks on with the testClocks option."
				/>
			) : list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				/>
			) : (
				<>
					<DomainListTable
						label="Test clocks"
						columns={COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={QUERY.limit}
						rowsRef={rowsRef}
						empty={
							<DomainEmpty
								title="No test clocks yet"
								body="A test clock holds customers whose billing time moves only when the clock advances. Create a clock, then create customers on it."
							/>
						}
					/>
					{list.data?.hasMore === true ? (
						<p className="domain-panel__empty">
							{`Showing the first ${COUNT.format(rows.length)} test clocks. Deleting unused clocks shows the rest.`}
						</p>
					) : null}
				</>
			)}

			<TestClockCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
