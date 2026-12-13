import type { ReactElement } from "react";

import type { RefundSummary } from "../../../../src/lanes/domain/contract";
import { StatusBadge } from "../../components/status-badge";
import { REFUND_STATUS_TONES, toneOf } from "../../lib/domain-format";
import { sentenceCase } from "../../lib/domain-labels";

type RefundState = Pick<RefundSummary, "status"> &
	Partial<Pick<RefundSummary, "sendStatus" | "error">>;

export const isRefundOutcomeUnknown = (refund: RefundState): boolean =>
	refund.sendStatus === "outcome_unknown" ||
	refund.status.toUpperCase() === "OUTCOME_UNKNOWN" ||
	refund.error?.code === "reversal_outcome_unknown";

export const RefundStatusBadge = ({
	refund,
	...props
}: {
	refund: RefundState;
	title?: string | undefined;
}): ReactElement => {
	const unknown = isRefundOutcomeUnknown(refund);
	return (
		<StatusBadge
			{...props}
			tone={
				unknown
					? "warning"
					: toneOf(REFUND_STATUS_TONES, refund.status.toUpperCase())
			}
		>
			{unknown ? "Outcome unknown" : sentenceCase(refund.status)}
		</StatusBadge>
	);
};
