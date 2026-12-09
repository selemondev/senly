import type { WideEvent } from "evlog";

import type { LogFields, LogFieldValue } from "./fields.js";
import type { LogEnricher } from "./logger.js";

const isPlainObject = (
	value: unknown,
): value is Readonly<Record<string, LogFieldValue>> =>
	Object.prototype.toString.call(value) === "[object Object]";

export const createRuntimeEnricher = (
	runtime: NonNullable<LogFields["runtime"]>,
): LogEnricher => {
	return (event: WideEvent) => {
		const currentRuntime = isPlainObject(event.runtime) ? event.runtime : {};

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
