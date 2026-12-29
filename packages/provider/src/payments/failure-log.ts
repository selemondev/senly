import {
	type PaymentErrorDefinition,
	type PaymentErrorSource,
	providerPaymentError,
} from "@senly/errors";
import { ERROR_TYPE } from "@senly/errors/types";
import type { createProviderLog } from "@senly/logger";

import type { ProviderOperation } from "../errors";

export function defineFailureLog(
	source: PaymentErrorSource,
	unconfirmed: PaymentErrorDefinition,
) {
	return (
		log: ReturnType<typeof createProviderLog>,
		operation: ProviderOperation,
		providerCode: string,
	) => {
		const unknown = providerCode === "outcome_unknown";
		const error = unknown
			? unconfirmed
			: providerPaymentError(operation, providerCode, new Date(), source)
					.definition;
		log.set({
			outcome: unknown ? "degraded" : "failed",
			error: {
				code: error.code,
				message: error.message,
				statusCode: error.statusCode,
			},
			details: {
				providerCode,
				action: error.action,
				retry: error.agent.retry,
				needsCustomer: error.agent.needs_customer,
				url: error.url,
			},
		});
		if (unknown || error.type === ERROR_TYPE.AUTHENTICATION)
			log.error(error.message);
		else log.warn(error.message);
	};
}
