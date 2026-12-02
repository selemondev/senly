import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Clock, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../../src/lanes/domain/contract";
import type {
	TestClockListRow,
	TestClockStatus,
} from "../../../../src/lanes/domain/contract";
import { CountCell, EmptyCell } from "../../components/cells";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell, TimeCell } from "../../components/time-cell";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { DomainLaneError } from "../../lib/domain-client";
import { formatDateTime } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useTestClockList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { NextEventCell, useClockRowItems } from "./list-cells";
import { offsetLabel } from "./offset";
import type { TestClocksSearch } from "./search";
import { TestClockCreateSheet } from "./write";

const route = getRouteApi("/test-clocks/");

const COUNT = new Intl.NumberFormat();

const STATUS: Record<TestClockStatus, { label: string; tone: StatusTone }> = {
	READY: { label: "Ready", tone: "positive" },
	ADVANCING: { label: "Advancing", tone: "info" },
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
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		required: true,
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
		cell: (clock) => <TestClockStatusBadge status={clock.status} />,
	},
	{
		id: "advanceTarget",
		header: "Advancing to",
		kind: "datetime",
		priority: 2,
		cell: (clock) =>
			clock.status === "ADVANCING" && clock.advanceTarget !== null ? (
				formatDateTime(clock.advanceTarget)
			) : (
				<EmptyCell />
			),
	},
	{
		id: "time",
		header: "Clock time",
		kind: "datetime",
		priority: 1,
		cell: (clock) => (
			<StreamTimeCell
				iso={clock.frozenTime}
				testClock={{ id: clock.id, name: clock.name }}
			/>
		),
	},
	{
		id: "offset",
		header: "Offset",
		kind: "text",
		priority: 2,
		title: (clock) =>
			`Clock time ${formatDateTime(clock.frozenTime)} against now`,
		cell: (clock) => offsetLabel(clock.frozenTime, Date.now()),
	},
	{
		id: "nextEvent",
		header: "Next event",
		kind: "text",
		priority: 2,
		cell: (clock) => <NextEventCell event={clock.nextEvent} />,
	},
	{
		id: "customers",
		header: "Customers",
		kind: "count",
		priority: 2,
		cell: (clock) => <CountCell value={clock.customerCount} />,
	},
	{
		id: "subscriptions",
		header: "Subscriptions",
		kind: "count",
		priority: 2,
		cell: (clock) => <CountCell value={clock.subscriptionCount} />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (clock) => <TimeCell iso={clock.createdAt} />,
	},
	idColumn((clock) => clock.id),
];

const QUERY = { limit: DOMAIN_LIST_LIMIT_MAX };

const OFF_REASON = "test clocks are off";

export const TestClocksListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);
	const list = useTestClockList(client, QUERY);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const rows = list.data?.data ?? [];
	const off =
		list.error instanceof DomainLaneError &&
		list.error.code === "test_clocks_disabled";
	const createBlocked = handshake.readOnly
		? READ_ONLY_REASON
		: off
			? OFF_REASON
			: null;
	const rowItems = useClockRowItems();
	const setColumns = (columns: TestClocksSearch["columns"]): void => {
		void navigate({
			search: (prev) => ({ ...prev, columns }),
			replace: true,
		});
	};
	const shownColumns = useListColumns(
		"test-clocks",
		search.columns,
		setColumns,
	);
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
							<Plus aria-hidden="true" data-icon="inline-start" />
							Create test clock
						</Button>
					</div>
				)}
			</div>

			{off ? null : (
				<DataTableToolbar
					filters={null}
					filtered={false}
					onReset={() => {}}
					end={
						<>
							<Button
								variant="ghost"
								size="icon"
								aria-label="Refresh test clocks"
								pending={refreshing}
								onClick={refresh}
							>
								<RefreshCw aria-hidden="true" />
							</Button>
							<ViewMenu
								columns={COLUMNS}
								value={shownColumns.value}
								onChange={shownColumns.onChange}
							/>
						</>
					}
				/>
			)}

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
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={QUERY.limit}
						rowsRef={rowsRef}
						onColumnsChange={shownColumns.onChange}
						rowActions={(clock) => ({
							open: (
								<Link
									to="/test-clocks/$id"
									params={{ id: clock.id }}
									state={{ from: "list" }}
								/>
							),
							table: "test_clocks",
							items: rowItems(clock),
						})}
						empty={
							<DomainEmpty
								icon={<Clock />}
								title="No test clocks yet"
								body="A test clock holds customers whose billing time moves only when the clock advances. Create a clock, then create customers on it."
								action={
									createBlocked !== null ? undefined : (
										<Button
											variant="outline"
											size="sm"
											onClick={() => setCreating(true)}
										>
											<Plus aria-hidden="true" data-icon="inline-start" />
											Create test clock
										</Button>
									)
								}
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
