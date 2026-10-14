import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { DateTimePicker } from "@senly/ui/date-time-picker";
import { Field, FieldError, FieldLabel } from "@senly/ui/field";
import { Link } from "@tanstack/react-router";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { FormEvent, ReactElement } from "react";

import type {
	TestClockFailure,
	TestClockSummary,
} from "../../../../src/lanes/domain/contract";
import {
	Field as DetailField,
	FieldGrid,
	timeValue,
} from "../../components/detail-fields";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import type { DomainClient } from "../../lib/domain-client";
import { formatDateTime, shortId } from "../../lib/domain-format";
import { useAdvanceTestClock } from "../../lib/queries";
import { DomainErrorPanel } from "../customers/errors";
import {
	ADVANCE_STEPS,
	advanceFailure,
	advanceTarget,
	defaultAdvanceInput,
	localInputValue,
	parseAdvanceTo,
} from "./advance";

export const ADVANCING_REASON = "the clock is advancing";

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

/**
 * Stays mounted across advances: a remount would replace the status region, so the change to
 * READY or FAILED would go unannounced and focus would fall to the page body.
 */
export const AdvanceCard = ({
	client,
	clock,
	readOnly,
}: {
	client: DomainClient;
	clock: TestClockSummary;
	readOnly: boolean;
}): ReactElement => {
	const advance = useAdvanceTestClock(client, clock.id);
	const [to, setTo] = useState(() => defaultAdvanceInput(clock.frozenTime));
	const [toError, setToError] = useState<string | null>(null);
	const toId = useId();
	const toErrorId = useId();
	const advancing = clock.status === "ADVANCING";
	const reason = readOnly
		? READ_ONLY_REASON
		: advancing
			? ADVANCING_REASON
			: null;
	const blocked = reason !== null || advance.isPending;

	// A finished advance moved the clock, so the field starts again from its new time.
	useEffect(() => {
		if (advancing) return;
		setTo(defaultAdvanceInput(clock.frozenTime));
		setToError(null);
	}, [advancing, clock.frozenTime]);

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
		<Card className="domain-card">
			<h2 className="domain-card__title">Advance</h2>
			{/* Pre-rendered and outside the busy region, so every status change is announced. */}
			<p className="domain-panel__empty" role="status">
				{statusLine(clock)}
			</p>
			<div className="test-clock-advance" aria-busy={advancing}>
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
							<FieldLabel htmlFor={toId}>Advance to</FieldLabel>
							<DateTimePicker
								id={toId}
								className="test-clock-advance__picker"
								min={localInputValue(clock.frozenTime)}
								value={to}
								disabled={blocked}
								invalid={toError !== null}
								aria-describedby={toError === null ? undefined : toErrorId}
								onValueChange={setTo}
							/>
							<FieldError id={toErrorId} match={toError !== null}>
								{toError}
							</FieldError>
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

export const AdvanceFailureAlert = ({
	failure,
}: {
	failure: TestClockFailure;
}): ReactElement => {
	const { code, message, event, failedAt } = advanceFailure(failure);
	return (
		<Alert variant="destructive" className="domain-error test-clock-failure">
			<TriangleAlert aria-hidden="true" />
			<AlertTitle className="domain-error__head">
				<h2 className="domain-error__title">The last advance stopped</h2>
				<code className="domain-error__code" translate="no">
					{code}
				</code>
			</AlertTitle>
			<AlertDescription>
				<p className="domain-error__body">{message}</p>
				{event === null && failedAt === null ? null : (
					<FieldGrid>
						{event === null ? null : (
							<DetailField
								label="Failed event"
								value={event.label ?? event.type}
								mono={event.label === null}
							/>
						)}
						{event === null ? null : (
							<DetailField
								label={event.record}
								hideWhenNull
								mono
								truncate
								title={event.id ?? undefined}
								value={
									event.route === null ? (
										event.id
									) : (
										<Link
											className="domain-field__link"
											to={event.route.to}
											params={{ id: event.route.id }}
										>
											{shortId(event.route.id)}
										</Link>
									)
								}
							/>
						)}
						<DetailField
							label="Clock time at failure"
							hideWhenNull
							value={timeValue(failedAt)}
						/>
					</FieldGrid>
				)}
			</AlertDescription>
		</Alert>
	);
};
