import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	PaymentIntentCallback,
	PayoutCallback,
} from "../../../src/lanes/domain/contract";
import { initialCallbacksSearch } from "../routes/callbacks/search";
import { EmptyCell } from "./cells";
import { StatusBadge } from "./status-badge";

export const FailureReasonCell = ({
	providerCode,
	message,
	code,
}: {
	providerCode: string | null | undefined;
	message: string | null | undefined;
	code?: string | null | undefined;
}): ReactElement => {
	const text = [providerCode ?? null, message ?? code ?? null]
		.filter((part): part is string => part !== null && part !== "")
		.join(" ");
	if (text === "") return <EmptyCell />;
	return (
		<span className="domain-cell__clip" title={text} translate="no">
			{text}
		</span>
	);
};

export const INTENT_CALLBACK_LABELS: Record<PaymentIntentCallback, string> = {
	received: "Received",
	waiting: "Waiting",
	none: "None yet",
};

export const PAYOUT_CALLBACK_LABELS: Record<PayoutCallback, string> = {
	result: "Result received",
	timeout: "Queue timeout",
	waiting: "Waiting",
	none: "None yet",
};

export const IntentCallbackCell = ({
	state,
	paymentIntentId,
	processing,
}: {
	state: PaymentIntentCallback;
	paymentIntentId: string;
	processing: boolean;
}): ReactElement => {
	if (state === "received") {
		return (
			<Link
				to="/callbacks"
				search={{ ...initialCallbacksSearch, paymentIntent: paymentIntentId }}
				className="domain-row-link"
			>
				<StatusBadge tone="positive">
					{INTENT_CALLBACK_LABELS[state]}
				</StatusBadge>
			</Link>
		);
	}
	if (state === "waiting") {
		return (
			<StatusBadge
				tone="info"
				title="The payment request went out under 45 seconds ago"
			>
				{INTENT_CALLBACK_LABELS[state]}
			</StatusBadge>
		);
	}
	if (!processing) return <EmptyCell />;
	return (
		<StatusBadge
			tone="warning"
			title="No callback 45 seconds after the payment request; check that the provider can reach the callback URL"
		>
			{INTENT_CALLBACK_LABELS[state]}
		</StatusBadge>
	);
};

export const PayoutCallbackCell = ({
	state,
	pending,
}: {
	state: PayoutCallback;
	pending: boolean;
}): ReactElement => {
	if (state === "result") {
		return (
			<StatusBadge tone="positive">{PAYOUT_CALLBACK_LABELS[state]}</StatusBadge>
		);
	}
	if (state === "timeout") {
		return (
			<StatusBadge
				tone="warning"
				title="The provider sent the queue timeout callback; the result callback has not arrived"
			>
				{PAYOUT_CALLBACK_LABELS[state]}
			</StatusBadge>
		);
	}
	if (state === "waiting") {
		return (
			<StatusBadge
				tone="info"
				title="The payout request went out under 2 minutes ago"
			>
				{PAYOUT_CALLBACK_LABELS[state]}
			</StatusBadge>
		);
	}
	if (!pending) return <EmptyCell />;
	return (
		<StatusBadge
			tone="warning"
			title="No callback 2 minutes after the payout request; check the result and queue timeout URLs"
		>
			{PAYOUT_CALLBACK_LABELS[state]}
		</StatusBadge>
	);
};
