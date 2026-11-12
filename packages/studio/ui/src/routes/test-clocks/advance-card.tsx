import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { DateTimePicker } from "@senly/ui/date-time-picker";
import { Field, FieldError, FieldLabel } from "@senly/ui/field";
import { toast } from "@senly/ui/toast";
import type { UseMutationResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactElement } from "react";

import { TEST_CLOCK_ADVANCING_REASON } from "../../../../src/lanes/domain/contract";
import type {
	TestClockAdvanceInput,
	TestClockFailure,
	TestClockSummary,
} from "../../../../src/lanes/domain/contract";
import {
	Field as DetailField,
	FieldGrid,
	timeValue,
} from "../../components/detail-fields";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatDateTime, shortId } from "../../lib/domain-format";
import { DomainErrorPanel } from "../customers/errors";
import {
	ADVANCE_STEPS,
	advanceFailure,
	advanceTarget,
	defaultAdvanceInput,
	localInputValue,
	parseAdvanceTo,
} from "./advance";
import type { AdvanceStep } from "./advance";

export type AdvanceMutation = UseMutationResult<
	TestClockSummary,
	Error,
	TestClockAdvanceInput
>;

export const ADVANCING_REASON = TEST_CLOCK_ADVANCING_REASON.toLowerCase();

export const testClockBlockReason = (
	clock: TestClockSummary,
	readOnly: boolean,
	advancePending: boolean,
): string | null => {
	if (readOnly) return READ_ONLY_REASON;
	if (advancePending || clock.status === "ADVANCING") {
		return ADVANCING_REASON;
	}
	return null;
};

const statusLine = (clock: TestClockSummary): string => {
	switch (clock.status) {
		case "ADVANCING":
			return `Advancing to ${formatDateTime(clock.advanceTarget)}. The controls return when it finishes.`;
		case "FAILED":
			return "The last advance stopped at an event that failed. Fix the cause, then advance again to resume.";
		case "READY":
			return "Advancing runs every renewal, invoice, payment and expiry that falls due up to the chosen time.";
	}
};

type AdvanceTrigger = AdvanceStep | "to";

const settledAdvance = (
	clock: TestClockSummary,
	from: string,
): "advanced" | "failed" | null => {
	if (clock.status === "FAILED") return "failed";
	if (clock.status === "READY" && clock.frozenTime !== from) return "advanced";
	return null;
};

export const AdvanceCard = ({
	advance,
	clock,
	readOnly,
	timeZone,
}: {
	advance: AdvanceMutation;
	clock: TestClockSummary;
	readOnly: boolean;
	timeZone: string;
}): ReactElement => {
	const [trigger, setTrigger] = useState<AdvanceTrigger>("to");
	const [to, setTo] = useState(() => defaultAdvanceInput(clock.frozenTime));
	const [toError, setToError] = useState<string | null>(null);
	const toId = useId();
	const toErrorId = useId();
	const advancing = clock.status === "ADVANCING";
	const reason = testClockBlockReason(clock, readOnly, advance.isPending);
	const blocked = reason !== null;
	const running = advance.isPending || advancing ? trigger : null;
	const advancedFrom = useRef<string | null>(null);

	useEffect(() => {
		if (advancing) return;
		setTo(defaultAdvanceInput(clock.frozenTime));
		setToError(null);
	}, [advancing, clock.frozenTime]);

	useEffect(() => {
		const from = advancedFrom.current;
		if (from === null) return;
		const settled = settledAdvance(clock, from);
		if (settled === null) return;
		advancedFrom.current = null;
		if (settled === "advanced") {
			toast.success({
				title: "Test clock advanced",
				description: `${clock.name} · ${formatDateTime(clock.frozenTime)}`,
			});
		}
	}, [clock]);

	const run = (next: AdvanceTrigger, target: string): void => {
		setTrigger(next);
		advancedFrom.current = clock.frozenTime;
		advance.mutate(
			{ to: target },
			{
				onError: () => {
					advancedFrom.current = null;
				},
			},
		);
	};

	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		if (blocked) return;
		const parsed = parseAdvanceTo(to, clock.frozenTime);
		if (!parsed.ok) {
			setToError(parsed.message);
			return;
		}
		setToError(null);
		run("to", parsed.to);
	};

	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Advance</h2>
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
								pending={running === step}
								focusableWhenDisabled
								aria-label={
									reason === null
										? `Advance ${label}`
										: disabledActionLabel(`Advance ${label}`, reason)
								}
								onClick={() =>
									run(step, advanceTarget(clock.frozenTime, step, timeZone))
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
							pending={running === "to"}
							focusableWhenDisabled
							aria-label={
								reason === null
									? undefined
									: disabledActionLabel("Advance clock", reason)
							}
						>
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
