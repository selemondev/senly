import type { WideEvent } from "evlog";

import type { LogFields } from "./fields.js";
import type { LogEnricher } from "./logger.js";

/** Adds normalized runtime metadata to every event. */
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

/** Preserves inference when declaring a logger enricher. */
export const createEnricher = (enricher: LogEnricher): LogEnricher => enricher;
