import type { WideEvent } from "evlog";

import type { LogFields } from "./fields.js";
import type { LogEnricher } from "./logger.js";

export const createRuntimeEnricher = (
	runtime: NonNullable<LogFields["runtime"]>,
): LogEnricher => {
	return (event: WideEvent) => {
		const currentRuntime =
			event.runtime !== null &&
			typeof event.runtime === "object" &&
			!Array.isArray(event.runtime)
				? event.runtime
				: {};

		return {
			...event,
			runtime: {
				...currentRuntime,
				...runtime,
			},
		};
	};
};

export const createEnricher = (enricher: LogEnricher): LogEnricher => enricher;
