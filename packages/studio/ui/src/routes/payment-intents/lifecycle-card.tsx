import { Card } from "@senly/ui/card";
import { Check, Circle, CircleDot, Minus, X } from "lucide-react";
import type { ReactElement } from "react";

import type { PaymentIntentDetail } from "../../../../src/lanes/domain/contract";
import { StreamTimeCell } from "../../components/time-cell";
import { useNow } from "../../lib/use-now";
import { lifecycleSteps } from "./lifecycle";
import type { LifecycleState, LifecycleStep } from "./lifecycle";

import "./lifecycle.css";

const STATE_LABELS: Record<LifecycleState, string> = {
	done: "Done",
	current: "In progress",
	pending: "Not reached",
	failed: "Failed",
	skipped: "Skipped",
};

const StateIcon = ({ state }: { state: LifecycleState }): ReactElement => {
	switch (state) {
		case "done":
			return <Check size={14} aria-hidden="true" />;
		case "current":
			return <CircleDot size={14} aria-hidden="true" />;
		case "failed":
			return <X size={14} aria-hidden="true" />;
		case "skipped":
			return <Minus size={14} aria-hidden="true" />;
		case "pending":
			return <Circle size={14} aria-hidden="true" />;
	}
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

const Step = ({
	step,
	now,
}: {
	step: LifecycleStep;
	now: Date;
}): ReactElement => (
	<li className="lifecycle__step" data-state={step.state}>
		<span className="lifecycle__icon">
			<StateIcon state={step.state} />
		</span>
		<span className="lifecycle__label">
			{step.label}
			<span className="lifecycle__state"> · {STATE_LABELS[step.state]}</span>
		</span>
		{step.at === null ? null : (
			<span className="lifecycle__time">
				<StreamTimeCell iso={step.at} />
			</span>
		)}
		{step.waitingSince === null ? null : (
			<span className="lifecycle__time" role="status">
				{waitedText(step.waitingSince, now)}
			</span>
		)}
		{step.note === null ? null : (
			<span className="lifecycle__note">{step.note}</span>
		)}
	</li>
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
			<ol className="lifecycle" aria-label="Payment lifecycle">
				{steps.map((step) => (
					<Step key={step.id} step={step} now={now} />
				))}
			</ol>
		</Card>
	);
};
