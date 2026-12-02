import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { FastForward, RotateCw } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import {
	subscriptionStatusSchema,
	TEST_CLOCK_TIMELINE_LIMIT,
} from "../../../../src/lanes/domain/contract";
import type {
	TestClockAdvanceRecord,
	TestClockUpcoming,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import {
	EmptyCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import { CustomerCell } from "../../components/customer-cell";
import { DetailActions } from "../../components/detail-actions";
import {
	ActivityCard,
	KeyFacts,
	RawDataCard,
	RelatedRecords,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedCard } from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell, TimeCell } from "../../components/time-cell";
import { eventActivityRow } from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { disabledActionLabel } from "../../lib/detail-copy";
import { formatDateTime, handshakeTimeZone } from "../../lib/domain-format";
import { useAdvanceTestClock, useTestClock } from "../../lib/queries";
import { useNow } from "../../lib/use-now";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import "./test-clocks.css";
import { customerName } from "../customers/format";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { SUBSCRIPTION_STATUS_LABELS } from "../subscriptions/format";
import {
	ADVANCE_ANCHOR,
	AdvanceCard,
	AdvanceFailureAlert,
	testClockBlockReason,
} from "./advance-card";
import type { AdvanceMutation } from "./advance-card";
import { TestClockStatusBadge } from "./list";
import { offsetLabel } from "./offset";
import { TestClockDeleteDialog } from "./write";

const route = getRouteApi("/test-clocks/$id");

const TABLE = "test_clocks";

const SUBSCRIPTION_FILTER_LABELS = {
	status: SUBSCRIPTION_STATUS_LABELS,
};

const CUSTOMER_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedRow<"test-clocks.customers">>
> = [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		required: true,
		cell: (customer) => (
			<CustomerCell
				id={customer.id}
				name={customerName(customer)}
				email={customer.email}
				lead
			/>
		),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "id",
		priority: 2,
		cell: (customer) => <TextCell value={customer.phoneNumber} identifier />,
	},
	{
		id: "totalPaid",
		header: "Total paid",
		kind: "money",
		priority: 2,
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
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (customer) => <TimeCell iso={customer.createdAt} />,
	},
];

const CUSTOMER_TABLE_COLUMNS: RelatedColumn<
	RelatedRow<"test-clocks.customers">
>[] = withIdColumn(
	withSortKeys(CUSTOMER_COLUMNS, { created: "created" }),
	(customer) => customer.id,
);

const SUBSCRIPTION_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedRow<"test-clocks.subscriptions">>
> = [
	{
		id: "id",
		header: "Subscription",
		kind: "id",
		priority: 1,
		required: true,
		cell: (subscription) => (
			<LinkedRecordCell
				link={{ to: "/subscriptions/$id", params: { id: subscription.id } }}
				id={subscription.id}
			/>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (subscription) => {
			const status = subscriptionStatusSchema.safeParse(subscription.status);
			return status.success ? (
				<SubscriptionStatusBadge status={status.data} />
			) : (
				<StatusBadge tone="neutral">{subscription.status}</StatusBadge>
			);
		},
	},
	{
		id: "customer",
		header: "Customer",
		kind: "id",
		priority: 2,
		cell: (subscription) => (
			<LinkedRecordCell
				link={{
					to: "/customers/$id",
					params: { id: subscription.customerId },
				}}
				id={subscription.customerId}
			/>
		),
	},
	{
		id: "next",
		header: "Next billing",
		kind: "datetime",
		priority: 2,
		cell: (subscription) => (
			<TimeCell iso={subscription.trialEnd ?? subscription.currentPeriodEnd} />
		),
	},
];

const SUBSCRIPTION_TABLE_COLUMNS: RelatedColumn<
	RelatedRow<"test-clocks.subscriptions">
>[] = withSortKeys(SUBSCRIPTION_COLUMNS, {
	status: "status",
	next: "periodEnd",
});

const OUTCOME = {
	ready: { label: "Completed", tone: "positive" },
	failed: { label: "Failed", tone: "negative" },
	advancing: { label: "Advancing", tone: "info" },
} as const;

const causedSummary = (advance: TestClockAdvanceRecord): string =>
	advance.caused.length === 0
		? "No events recorded"
		: advance.caused.map(({ type, count }) => `${count} ${type}`).join(", ");

const ADVANCE_COLUMNS: ReadonlyArray<DomainColumn<TestClockAdvanceRecord>> = [
	{
		id: "range",
		header: "From → to (clock time)",
		kind: "datetime",
		priority: 1,
		cell: (advance) => (
			<span className="domain-chip-group">
				<TimeCell iso={advance.from} />
				<span aria-hidden="true">→</span>
				<TimeCell iso={advance.to} />
			</span>
		),
	},
	{
		id: "outcome",
		header: "Outcome",
		kind: "status",
		priority: 1,
		cell: (advance) => (
			<StatusBadge tone={OUTCOME[advance.outcome].tone}>
				{OUTCOME[advance.outcome].label}
			</StatusBadge>
		),
	},
	{
		id: "caused",
		header: "What it caused",
		kind: "text",
		priority: 2,
		cell: (advance) => causedSummary(advance),
		title: (advance) => causedSummary(advance),
	},
	{
		id: "started",
		header: "Started",
		kind: "datetime",
		priority: 3,
		cell: (advance) => <StreamTimeCell iso={advance.startedAt} />,
	},
];

const UPCOMING_LABELS: Record<TestClockUpcoming["kind"], string> = {
	renewal: "Renewal",
	trial_end: "Trial end",
};

const upcomingColumns = (
	advance: AdvanceMutation,
	blocked: string | null,
): ReadonlyArray<DomainColumn<TestClockUpcoming & { id: string }>> => [
	{
		id: "kind",
		header: "Coming up",
		kind: "text",
		priority: 1,
		cell: (item) => UPCOMING_LABELS[item.kind],
	},
	{
		id: "at",
		header: "Clock time",
		kind: "datetime",
		priority: 1,
		cell: (item) => <StreamTimeCell iso={item.at} />,
	},
	{
		id: "subscription",
		header: "Subscription",
		kind: "id",
		priority: 2,
		cell: (item) => (
			<LinkedRecordCell
				link={{ to: "/subscriptions/$id", params: { id: item.subscriptionId } }}
				id={item.subscriptionId}
			/>
		),
	},
	{
		id: "advance",
		header: "Advance",
		kind: "status",
		priority: 1,
		hideHeader: true,
		cell: (item) => (
			<Button
				variant="ghost"
				size="xs"
				disabled={blocked !== null}
				focusableWhenDisabled
				pending={advance.isPending}
				aria-label={
					blocked === null
						? `Advance to ${formatDateTime(item.at)}`
						: disabledActionLabel("Advance to here", blocked)
				}
				onClick={() => advance.mutate({ to: item.at })}
			>
				<FastForward aria-hidden="true" data-icon="inline-start" />
				Advance to here
			</Button>
		),
	},
];

const SKELETON: SkeletonLayout = {
	aside: [{ kind: "fields", title: "Details", count: 6 }],
	main: [
		{ kind: "fields", title: "Advance", count: 2 },
		{ kind: "table", title: "Coming up", rows: 2 },
		{ kind: "table", title: "Advance history", rows: 2 },
		{ kind: "table", title: "Customers on this clock", rows: 3 },
		{ kind: "table", title: "Subscriptions on this clock", rows: 3 },
		{ kind: "table", title: "Activity", rows: 3 },
	],
};

export const TestClockDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const navigate = useNavigate();
	const { handshake } = useConnection();
	const now = useNow();
	const [deleted, setDeleted] = useState(false);
	const [removing, setRemoving] = useState(false);
	const detail = useTestClock(client, id, !deleted);
	const advance = useAdvanceTestClock(client, id, "inline");
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined && !deleted,
	});

	const back = <DetailBackLink to="/test-clocks">Test clocks</DetailBackLink>;

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Test clocks"
				notFound="unknown_test_clock"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { clock, customers, timeline, subscriptions, advances, upcoming } =
		detail.data;
	const readOnly = handshake.readOnly;
	const blocked = testClockBlockReason(clock, readOnly, advance.isPending);
	const failedAdvance =
		clock.status === "FAILED"
			? advances.find((record) => record.outcome === "failed")
			: undefined;
	const offset = offsetLabel(clock.frozenTime, now.getTime());
	const activity: ActivityRow[] = [
		...timeline.map((event) => eventActivityRow(event)),
		...advances.map((record) => ({
			id: record.id,
			kind: "timeline" as const,
			at: record.startedAt,
			title: `Advance to ${formatDateTime(record.to)}`,
			detail: causedSummary(record),
			status: OUTCOME[record.outcome],
			link: { to: "/events/$id" as const, params: { id: record.id } },
		})),
	];

	return (
		<DetailPage
			title={clock.name}
			section="Test clocks"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Test clock"
					title={clock.name}
					status={<TestClockStatusBadge status={clock.status} />}
					meta={[
						<DetailStamp key="time">
							<TimeCell iso={clock.frozenTime} prefix="Clock time" />
						</DetailStamp>,
					]}
					createdAt={clock.createdAt}
					id={clock.id}
					idSubject="test clock ID"
					actions={
						<DetailActions
							menuLabel="More test clock actions"
							menu={[
								openInDatabaseMenuItem({ table: TABLE, id: clock.id }),
								{
									id: "delete",
									label: "Delete test clock…",
									destructive: true,
									disabledReason: blocked,
									onSelect: () => setRemoving(true),
								},
							]}
						/>
					}
				/>
			}
			attention={
				clock.failure === null ? null : (
					<AdvanceFailureAlert
						failure={clock.failure}
						action={
							failedAdvance === undefined ? (
								<Link
									className="domain-field__link"
									to="/test-clocks/$id"
									params={{ id: clock.id }}
									hash={ADVANCE_ANCHOR}
								>
									Advance the clock again
								</Link>
							) : (
								<Button
									variant="outline"
									size="sm"
									disabled={blocked !== null}
									focusableWhenDisabled
									pending={advance.isPending}
									aria-label={
										blocked === null
											? `Retry advance to ${formatDateTime(failedAdvance.to)}`
											: disabledActionLabel("Retry advance", blocked)
									}
									onClick={() => advance.mutate({ to: failedAdvance.to })}
								>
									<RotateCw aria-hidden="true" data-icon="inline-start" />
									Retry advance
								</Button>
							)
						}
					/>
				)
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{
								label: "Clock time",
								value: <TimeCell iso={clock.frozenTime} />,
							},
							{
								label: "Real time",
								value: <TimeCell iso={now.toISOString()} />,
							},
							{ label: "Offset", value: offset },
							{
								label: "Advance target",
								value:
									clock.advanceTarget === null ? null : (
										<TimeCell iso={clock.advanceTarget} />
									),
								hideWhenNull: true,
							},
							{ label: "Customers", value: String(customers.length) },
							{ label: "Subscriptions", value: String(subscriptions.length) },
						]}
					/>
				</>
			}
			main={
				<>
					<AdvanceCard
						advance={advance}
						clock={clock}
						readOnly={readOnly}
						timeZone={handshakeTimeZone(handshake)}
					/>

					<RelatedRecords
						title="Coming up"
						columns={upcomingColumns(advance, blocked)}
						rows={upcoming.map((item) => ({
							...item,
							id: `${item.subscriptionId}:${item.kind}`,
						}))}
						empty="Nothing is due."
					/>

					<RelatedCard
						title="Advance history"
						columns={ADVANCE_COLUMNS}
						rows={advances}
						empty="No advances yet."
					/>

					<RelatedPagedTable
						relation="test-clocks.customers"
						parentId={clock.id}
						title="Customers on this clock"
						noun="customers"
						columns={CUSTOMER_TABLE_COLUMNS}
					/>

					<RelatedPagedTable
						relation="test-clocks.subscriptions"
						parentId={clock.id}
						title="Subscriptions on this clock"
						noun="subscriptions"
						columns={SUBSCRIPTION_TABLE_COLUMNS}
						filterLabels={SUBSCRIPTION_FILTER_LABELS}
					/>

					<ActivityCard
						rows={activity}
						record="test clock"
						limit={TEST_CLOCK_TIMELINE_LIMIT}
					/>

					<RawDataCard record={clock} table={TABLE} id={clock.id} />

					<TestClockDeleteDialog
						clock={clock}
						open={removing}
						onOpenChange={setRemoving}
						onDeleted={() => {
							setDeleted(true);
							void navigate({ to: "/test-clocks" });
						}}
					/>
				</>
			}
		/>
	);
};
