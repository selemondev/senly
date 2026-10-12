import { realClock } from "@/core/context/clock";
import type { SenlyRuntimeEvent } from "@/core/runtime/events";
import { createRuntimeEventLogger } from "@/core/runtime/logging";
import type { PaymentContext } from "@/core/types/context";

import { redactEventValue } from "./event-schema";

export const emitEvent = <T = unknown>(
	context: PaymentContext,
	event: {
		type: string;
		data: T;
		id?: string;
		timestamp?: number;
	},
): SenlyRuntimeEvent<T> => {
	const redactedData = redactEventValue(event.data);

	const normalized = {
		id: event.id ?? crypto.randomUUID(),
		type: event.type,
		data: redactedData,
		timestamp: event.timestamp ?? realClock.now().getTime(),
	} satisfies SenlyRuntimeEvent<T>;

	const logger = createRuntimeEventLogger({
		requestId: (context as PaymentContext & { requestId?: string }).requestId,
		eventType: normalized.type,
	});

	logger.set({
		event: {
			id: normalized.id,
			type: normalized.type,
			timestamp: normalized.timestamp,
			data: normalized.data,
		},
		runtime: {
			service: context.appName,
			baseURL: context.baseURL,
			tunnelURL: context.tunnelURL,
			version: context.version,
		},
	});
	logger.info(normalized.type);

	return context.runtimeEvents.emit(normalized);
};
