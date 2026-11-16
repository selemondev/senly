import { Card } from "@senly/ui/card";
import type { ReactElement } from "react";

import type { PaymentIntentDetail } from "../../../../src/lanes/domain/contract";
import { Field, FieldGrid } from "../../components/detail-fields";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import type { StatusTone } from "../../lib/domain-format";
import { useNow } from "../../lib/use-now";
import { lifecycleSteps } from "./lifecycle";
import type { LifecycleState, LifecycleStep } from "./lifecycle";

const STATE_LABELS: Record<LifecycleState, string> = {
	done: "Done",
	current: "In progress",
	pending: "Not reached",
	failed: "Failed",
	skipped: "Skipped",
};

const STATE_TONES: Record<LifecycleState, StatusTone> = {
	done: "positive",
	current: "info",
	pending: "neutral",
	failed: "negative",
	skipped: "neutral",
};

const waitedText = (since: string, now: Date): string => {
	const seconds = Math.max(
		0,
		Math.floor((now.getTime() - new Date(since).getTime()) / 1000),
	);
	if (seconds < 60) return `waiting ${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return `waiting ${minutes}m ${seconds % 60}s`;
};

const StepValue = ({
	step,
	now,
}: {
	step: LifecycleStep;
	now: Date;
}): ReactElement => (
	<>
		<StatusBadge tone={STATE_TONES[step.state]}>
			{STATE_LABELS[step.state]}
		</StatusBadge>
		{step.at === null ? null : (
			<>
				{" "}
				<StreamTimeCell iso={step.at} />
			</>
		)}
		{step.waitingSince === null ? null : (
			<span role="status"> {waitedText(step.waitingSince, now)}</span>
		)}
		{step.note === null ? null : <> {step.note}</>}
	</>
);

export const LifecycleCard = ({
	detail,
}: {
	detail: PaymentIntentDetail;
}): ReactElement => {
	const steps = lifecycleSteps(detail);
	const now = useNow(1000);
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Lifecycle</h2>
			<FieldGrid>
				{steps.map((step) => (
					<Field
						key={step.id}
						label={step.label}
						value={<StepValue step={step} now={now} />}
					/>
				))}
			</FieldGrid>
		</Card>
	);
};
