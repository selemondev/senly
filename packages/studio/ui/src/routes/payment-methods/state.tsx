import { Badge } from "@senly/ui/badge";
import type { ReactElement } from "react";

import type { PaymentMethodState } from "../../../../src/lanes/domain/contract";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";

export const PAYMENT_METHOD_STATE_LABELS: Record<PaymentMethodState, string> = {
	default: "Attached",
	attached: "Attached",
	detached: "Detached",
	deleted: "Deleted",
};

export const PAYMENT_METHOD_STATE_TONES: Record<
	PaymentMethodState,
	StatusTone
> = {
	default: "positive",
	attached: "positive",
	detached: "neutral",
	deleted: "neutral",
};

export const PAYMENT_METHOD_STATE_FILTER_LABELS: Record<
	PaymentMethodState,
	string
> = {
	default: "Default",
	attached: "Attached",
	detached: "Detached",
	deleted: "Deleted",
};

export const ALL_LIVE_LABEL = "All live";

export const paymentMethodProviderLabel = (provider: string): string =>
	provider.toUpperCase() === "DARAJA" ? "M-Pesa" : providerLabel(provider);

export const PaymentMethodStateBadge = ({
	state,
}: {
	state: PaymentMethodState;
}): ReactElement => (
	<StatusBadge tone={PAYMENT_METHOD_STATE_TONES[state]}>
		{PAYMENT_METHOD_STATE_LABELS[state]}
	</StatusBadge>
);

export const DefaultBadge = ({
	className,
}: {
	className?: string;
}): ReactElement => (
	<Badge variant="outline" className={className}>
		Default
	</Badge>
);
