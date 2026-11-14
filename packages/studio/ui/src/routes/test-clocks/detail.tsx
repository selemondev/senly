import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import {
	TEST_CLOCK_HELD_EMAIL_LIMIT,
	TEST_CLOCK_TIMELINE_LIMIT,
} from "../../../../src/lanes/domain/contract";
import type {
	CustomerSummary,
	HeldEmailSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerCell } from "../../components/customer-cell";
import { DetailActions } from "../../components/detail-actions";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedCard, TimelineCard } from "../../components/related-cards";
import { TimeCell } from "../../components/time-cell";
import { handshakeTimeZone, orDash } from "../../lib/domain-format";
import { useAdvanceTestClock, useTestClock } from "../../lib/queries";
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
import { TestClockStatusBadge } from "./list";
import { TestClockDeleteDialog } from "./write";

const route = getRouteApi("/test-clocks/$id");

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
		cell: (email) => <TimeCell iso={email.clockTime} />,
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

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Advance", count: 2 },
	{ kind: "table", title: "Customers on this clock", rows: 3 },
	{ kind: "table", title: "Timeline", rows: 3 },
];

export const TestClockDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const navigate = useNavigate();
	const { handshake } = useConnection();
	const [deleted, setDeleted] = useState(false);
	const [removing, setRemoving] = useState(false);
	const detail = useTestClock(client, id, !deleted);
	const advance = useAdvanceTestClock(client, id, "inline");
	const heading = useRef<HTMLHeadingElement>(null);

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

	const { clock, customers, heldEmails, timeline } = detail.data;
	const readOnly = handshake.readOnly;

	return (
		<DetailPage title={clock.name} section="Test clocks">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={clock.name}
				status={<TestClockStatusBadge status={clock.status} />}
				meta={[
					<DetailStamp key="time" title="The clock's current time">
						<TimeCell iso={clock.frozenTime} prefix="Clock time" />
					</DetailStamp>,
					<CreatedStamp key="created" iso={clock.createdAt} />,
				]}
				id={clock.id}
				idSubject="test clock ID"
				actions={
					<DetailActions
						menuLabel="More test clock actions"
						menu={[
							{
								id: "delete",
								label: "Delete test clock…",
								destructive: true,
								disabledReason: testClockBlockReason(
									clock,
									readOnly,
									advance.isPending,
								),
								onSelect: () => setRemoving(true),
							},
						]}
					/>
				}
			/>

			{clock.failure === null ? null : (
				<AdvanceFailureAlert failure={clock.failure} />
			)}

			<AdvanceCard
				advance={advance}
				clock={clock}
				readOnly={readOnly}
				timeZone={handshakeTimeZone(handshake)}
			/>

			<RelatedCard
				title="Customers on this clock"
				columns={CUSTOMER_COLUMNS}
				rows={customers}
				empty="No customers on this clock yet. Create a customer with this clock's id as its test_clock_id."
			/>

			<RelatedCard
				title="Emails held back"
				columns={HELD_EMAIL_COLUMNS}
				rows={heldEmails}
				limit={TEST_CLOCK_HELD_EMAIL_LIMIT}
				empty="No emails held back yet. Customers on a test clock receive no emails; each one Senly would have sent is listed here with its clock time."
			/>

			<TimelineCard
				events={timeline}
				record="test clock"
				limit={TEST_CLOCK_TIMELINE_LIMIT}
			/>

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
