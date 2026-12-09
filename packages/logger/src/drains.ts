import type { LogDrain, LogDrainRecord } from "./logger.js";

const serializeEvent = (event: LogDrainRecord["event"]): string => {
	try {
		return JSON.stringify(event, (_key, value) =>
			Object.prototype.toString.call(value) === "[object BigInt]"
				? String(value)
				: value,
		);
	} catch {
		return JSON.stringify({
			environment: event.environment,
			level: event.level,
			message: "[unserializable log event]",
			service: event.service,
			timestamp: event.timestamp,
		});
	}
};

export const createConsoleDrain = (): LogDrain => (records) => {
	for (const { event } of records) {
		const method =
			event.level === "error"
				? "error"
				: event.level === "warn"
					? "warn"
					: "log";
		console[method](serializeEvent(event));
	}
};

export const createDrain = (drain: LogDrain): LogDrain => drain;
