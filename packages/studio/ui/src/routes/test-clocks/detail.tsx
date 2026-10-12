import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactElement } from "react";

import type {
	CustomerSummary,
	TestClockSummary,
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
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatDateTime, orDash } from "../../lib/domain-format";
import { useAdvanceTestClock, useTestClock } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import "./test-clocks.css";
import { DomainErrorPanel } from "../customers/errors";
import { customerName } from "../customers/format";
import {
	ADVANCE_STEPS,
	advanceTarget,
	localInputValue,
	parseAdvanceTo,
} from "./advance";
import { TestClockStatusBadge } from "./list";
import { TestClockDeleteDialog } from "./write";

const route = getRouteApi("/test-clocks/$id");

const ADVANCING_REASON = "the clock is advancing";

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

const statusLine = (clock: TestClockSummary): string => {
	switch (clock.status) {
		case "ADVANCING":
			return `Advancing to ${formatDateTime(clock.advanceTarget)}. The controls return when it finishes.`;
		case "FAILED":
			return "The last advance stopped at an event that failed. Fix the cause, then advance again to resume.";
		case "READY":
			return "Advancing runs every renewal, invoice, payment and expiry that falls due up to the time you choose.";
	}
};

/** Keyed by the clock's time, so a finished advance starts the form from the new time. */
const AdvanceCard = ({
	clock,
	readOnly,
}: {
	clock: TestClockSummary;
	readOnly: boolean;
}): ReactElement => {
	const client = useDomainClient();
	const advance = useAdvanceTestClock(client, clock.id);
	const [to, setTo] = useState(() =>
		localInputValue(advanceTarget(clock.frozenTime, "day")),
	);
	const [toError, setToError] = useState<string | null>(null);
	const advancing = clock.status === "ADVANCING";
	const reason = readOnly
		? READ_ONLY_REASON
		: advancing
			? ADVANCING_REASON
			: null;
	const blocked = reason !== null || advance.isPending;

	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		if (blocked) return;
		const parsed = parseAdvanceTo(to, clock.frozenTime);
		if (!parsed.ok) {
			setToError(parsed.message);
			return;
		}
		setToError(null);
		advance.mutate({ to: parsed.to });
	};

	return (
		<Card className="domain-card" aria-busy={advancing}>
			<h2 className="domain-card__title">Advance</h2>
			{/* Pre-rendered and always present, so the status change is announced. */}
			<p className="domain-panel__empty" role="status">
				{statusLine(clock)}
			</p>
			<div className="test-clock-advance">
				<div className="test-clock-advance__grid">
					<div
						className="test-clock-advance__steps"
						role="group"
						aria-label="Advance by"
					>
						{ADVANCE_STEPS.map(({ step, label }) => (
							<Button
								key={step}
								variant="outline"
								disabled={blocked}
								focusableWhenDisabled
								aria-label={
									reason === null
										? `Advance ${label}`
										: disabledActionLabel(`Advance ${label}`, reason)
								}
								onClick={() =>
									advance.mutate({ to: advanceTarget(clock.frozenTime, step) })
								}
							>
								{label}
							</Button>
						))}
					</div>
					<form className="test-clock-advance__to" onSubmit={submit}>
						<Field
							name="to"
							invalid={toError !== null}
							className="test-clock-advance__field"
						>
							<FieldLabel>Advance to</FieldLabel>
							<FieldControl
								type="datetime-local"
								value={to}
								disabled={blocked}
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									setTo(event.target.value)
								}
							/>
							<FieldError match={toError !== null}>{toError}</FieldError>
						</Field>
						<Button
							type="submit"
							disabled={blocked}
							focusableWhenDisabled
							aria-busy={advance.isPending}
							aria-label={
								reason === null
									? undefined
									: disabledActionLabel("Advance clock", reason)
							}
						>
							{advance.isPending || advancing ? (
								<LoaderCircle
									className="domain-spin"
									aria-hidden="true"
									data-icon="inline-start"
								/>
							) : null}
							Advance clock
						</Button>
					</form>
				</div>
			</div>
			{advance.error === null ? null : (
				<DomainErrorPanel error={advance.error} showBack={false} />
			)}
		</Card>
	);
};

export const TestClockDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const navigate = useNavigate();
	const { handshake } = useConnection();
	const [deleted, setDeleted] = useState(false);
	const [removing, setRemoving] = useState(false);
	const detail = useTestClock(client, id, !deleted);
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

	const { clock, customers, timeline } = detail.data;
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
				idLabel="Copy test clock id"
				actions={
					<DetailActions
						menuLabel="More test clock actions"
						menu={[
							{
								id: "delete",
								label: "Delete test clock…",
								destructive: true,
								disabledReason: readOnly
									? READ_ONLY_REASON
									: clock.status === "ADVANCING"
										? ADVANCING_REASON
										: null,
								onSelect: () => setRemoving(true),
							},
						]}
					/>
				}
			/>

			{clock.failure === null ? null : (
				<Alert variant="destructive" className="domain-error">
					<TriangleAlert aria-hidden="true" />
					<AlertTitle className="domain-error__head">
						<h2 className="domain-error__title">The last advance stopped</h2>
						<code className="domain-error__code" translate="no">
							{clock.failure.code}
						</code>
					</AlertTitle>
					<AlertDescription>
						<p className="domain-error__body">{clock.failure.message}</p>
					</AlertDescription>
				</Alert>
			)}

			<AdvanceCard
				key={`${clock.id}-${clock.frozenTime}`}
				clock={clock}
				readOnly={readOnly}
			/>

			<RelatedCard
				title="Customers on this clock"
				columns={CUSTOMER_COLUMNS}
				rows={customers}
				empty="No customers on this clock yet. Create a customer with this clock's id as its test_clock_id."
			/>

			<TimelineCard events={timeline} record="test clock" />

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
