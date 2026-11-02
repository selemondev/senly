import type { ReactElement } from "react";

import type {
	PaymentError,
	PaymentErrorAgent,
} from "../../../src/lanes/domain/contract";
import { Field, FieldGrid } from "./detail-fields";

export const agentRetryLabel = (agent: PaymentErrorAgent): string => {
	switch (agent.retry) {
		case "same_request":
			return "Retry the same request";
		case "new_payment":
			return "Start a new payment";
		case "after_wait":
			return agent.waitSeconds === null
				? "Retry after a wait"
				: `Retry after ${agent.waitSeconds} seconds`;
		case "none":
			return "Do not retry";
	}
};

/** Status tooltip text for a failed record: the error code, then its message. */
export const failureTitle = (
	code: string | null,
	message: string | null,
): string | undefined => {
	if (code !== null && message !== null) return `${code}: ${message}`;
	return code ?? message ?? undefined;
};

export const PaymentErrorFields = ({
	error,
}: {
	error: PaymentError;
}): ReactElement => (
	<FieldGrid>
		<Field label="Code" value={error.code} mono hideWhenNull />
		<Field label="Provider code" value={error.providerCode} mono hideWhenNull />
		<Field
			label="Agent retry"
			value={error.agent === null ? null : agentRetryLabel(error.agent)}
			hideWhenNull
		/>
		<Field
			label="Docs"
			hideWhenNull
			value={
				error.url === null ? null : (
					<a
						className="domain-field__link"
						href={error.url}
						target="_blank"
						rel="noreferrer"
						title={error.url}
					>
						{error.code === null
							? "Read the error docs"
							: `Read the ${error.code} docs`}
					</a>
				)
			}
		/>
		<Field label="Message" value={error.message} span="full" hideWhenNull />
		<Field label="Action" value={error.action} span="full" hideWhenNull />
		<Field
			label="Shown to the buyer"
			value={error.customerMessage}
			span="full"
			hideWhenNull
		/>
		<Field
			label="Agent instruction"
			value={error.agent?.instruction ?? null}
			span="full"
			hideWhenNull
		/>
	</FieldGrid>
);
