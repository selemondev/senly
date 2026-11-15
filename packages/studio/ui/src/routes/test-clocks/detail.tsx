import { Button } from "@senly/ui/button";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { FastForward } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import {
	TEST_CLOCK_HELD_EMAIL_LIMIT,
	TEST_CLOCK_TIMELINE_LIMIT,
} from "../../../../src/lanes/domain/contract";
import type {
	CustomerSummary,
	HeldEmailSummary,
	TestClockAdvanceRecord,
	TestClockSubscription,
	TestClockUpcoming,
} from "../../../../src/lanes/domain/contract";
import { LinkedRecordCell } from "../../components/cells";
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
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell, TimeCell } from "../../components/time-cell";
import { eventActivityRow } from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { disabledActionLabel } from "../../lib/detail-copy";
import {
	formatDateTime,
	handshakeTimeZone,
	orDash,
} from "../../lib/domain-format";
import { useAdvanceTestClock, useTestClock } from "../../lib/queries";
import { useNow } from "../../lib/use-now";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import "./test-clocks.css";
import { customerName } from "../customers/format";
import {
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

const HELD_EMAIL_COLUMNS: ReadonlyArray<DomainColumn<HeldEmailSummary>> = [
	{
		id: "type",
		header: "Email",
		kind: "id",
		priority: 1,
		cell: (email) => email.type,
	},
	{
		id: "recipient",
		header: "Recipient",
		kind: "text",
		priority: 1,
		cell: (email) => email.recipient,
	},
	{
		id: "clockTime",
		header: "Clock time",
		kind: "datetime",
		priority: 1,
		cell: (email) => <StreamTimeCell iso={email.clockTime} />,
	},
	{
		id: "data",
		header: "Data",
		kind: "id",
		priority: 2,
		className: "test-clock-email__data",
		cell: (email) => JSON.stringify(email.data),
		title: (email) => JSON.stringify(email.data, null, 2),
	},
];

const CUSTOMER_COLUMNS: ReadonlyArray<DomainColumn<CustomerSummary>> = [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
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
		cell: (customer) => (
			<span translate="no">{orDash(customer.phoneNumber)}</span>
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

type SubscriptionRow = TestClockSubscription;

const SUBSCRIPTION_COLUMNS: ReadonlyArray<DomainColumn<SubscriptionRow>> = [
	{
		id: "id",
		header: "Subscription",
		kind: "id",
		priority: 1,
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
		cell: (subscription) => (
			<StatusBadge tone="neutral">{subscription.status}</StatusBadge>
		),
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

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "fields", title: "Advance", count: 2 },
	{ kind: "table", title: "Coming up", rows: 2 },
	{ kind: "table", title: "Advance history", rows: 2 },
	{ kind: "table", title: "Customers on this clock", rows: 3 },
	{ kind: "table", title: "Activity", rows: 3 },
];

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
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		clock,
		customers,
		heldEmails,
		timeline,
		subscriptions,
		advances,
		upcoming,
	} = detail.data;
	const readOnly = handshake.readOnly;
	const blocked = testClockBlockReason(clock, readOnly, advance.isPending);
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
		<DetailPage title={clock.name} section="Test clocks">
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Test clock"
				title={clock.name}
				status={<TestClockStatusBadge status={clock.status} />}
				statusReason={
					clock.status === "ADVANCING"
						? {
								text: `Advancing to ${formatDateTime(clock.advanceTarget)}.`,
								tone: "warning",
							}
						: offset === "None"
							? null
							: { text: `Simulated time is ${offset} from real time.` }
				}
				meta={[
					<DetailStamp key="time" title="The clock's current time">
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

			{clock.failure === null ? null : (
				<AdvanceFailureAlert failure={clock.failure} />
			)}

			<KeyFacts
				facts={[
					{
						label: "Clock time",
						value: <TimeCell iso={clock.frozenTime} />,
						title: "The time this clock simulates",
					},
					{
						label: "Real time",
						value: <TimeCell iso={now.toISOString()} />,
						title: "The time on this machine",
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
				empty="Nothing is due. Renewals and trial ends of subscriptions on this clock appear here."
			/>

			<RelatedCard
				title="Advance history"
				columns={ADVANCE_COLUMNS}
				rows={advances}
				empty="This clock has not been advanced yet. Each advance lists its range, outcome and the events it caused."
			/>

			<RelatedCard
				title="Customers on this clock"
				columns={CUSTOMER_COLUMNS}
				rows={customers}
				empty="No customers on this clock yet. Create a customer with this clock's id as its test_clock_id."
			/>

			<RelatedCard
				title="Subscriptions on this clock"
				columns={SUBSCRIPTION_COLUMNS}
				rows={subscriptions}
				empty="No subscriptions on this clock yet."
			/>

			<RelatedCard
				title="Emails not sent"
				columns={HELD_EMAIL_COLUMNS}
				rows={heldEmails}
				limit={TEST_CLOCK_HELD_EMAIL_LIMIT}
				empty="No emails held back yet. Each held email lists its type, recipient, clock time and data."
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
		</DetailPage>
	);
};
