import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { DateTimePicker } from "@senly/ui/react/date-time-picker";
import { Field, FieldError, FieldLabel } from "@senly/ui/react/field";
import { toast } from "@senly/ui/react/toast";
import type { UseMutationResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactElement, ReactNode } from "react";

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
import { AttentionBanner } from "../../components/detail-layout";
import { useFieldErrors } from "../../components/use-field-errors";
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

export const ADVANCE_ANCHOR = "advance";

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
	const [toError, setToError] = useFieldErrors(
		to,
		(next): string | undefined => {
			const parsed = parseAdvanceTo(next, clock.frozenTime);
			return parsed.ok ? undefined : parsed.message;
		},
		undefined,
	);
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
		setToError(undefined);
	}, [advancing, clock.frozenTime, setToError]);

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
			document.getElementById(toId)?.focus();
			return;
		}
		setToError(undefined);
		run("to", parsed.to);
	};

	return (
		<Card id={ADVANCE_ANCHOR} className="domain-card">
			<h2 className="domain-card__title">Advance</h2>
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
							required
							invalid={toError !== undefined}
							className="test-clock-advance__field"
						>
							<FieldLabel htmlFor={toId}>Advance to</FieldLabel>
							<DateTimePicker
								id={toId}
								className="test-clock-advance__picker"
								min={localInputValue(clock.frozenTime)}
								value={to}
								disabled={blocked}
								invalid={toError !== undefined}
								aria-describedby={toError === undefined ? undefined : toErrorId}
								onValueChange={setTo}
							/>
							<FieldError id={toErrorId} match={toError !== undefined}>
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
	action,
}: {
	failure: TestClockFailure;
	action?: ReactNode;
}): ReactElement => {
	const { code, message, event, failedAt } = advanceFailure(failure);
	return (
		<AttentionBanner title="The last advance stopped" action={action}>
			<div className="test-clock-failure">
				<p>{message}</p>
				<FieldGrid>
					<DetailField label="Error code" value={code} mono />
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
			</div>
		</AttentionBanner>
	);
};
