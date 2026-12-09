import type { LogFieldInput } from "@senly/logger";

import { realClock } from "@/core/context/clock";
import type { SenlyRuntimeEvent } from "@/core/runtime/events";
import { createRuntimeEventLogger } from "@/core/runtime/logging";
import type { PaymentRequestContext } from "@/core/types/context";

import { redactEventValue } from "./event-schema";

type LogFieldValue = LogFieldInput["details"];

// STRUCTURAL: runtime event payloads carry arbitrary redacted data normalized for structured logging.
const toLogFieldValue = (value: unknown): LogFieldValue => {
	const seen = new Set<unknown>();
	// STRUCTURAL: recursive structural walk over arbitrary runtime event payload values.
	const convert = (current: unknown): LogFieldValue => {
		if (current === null || current === undefined) {
			return current;
		}
		const tag = Object.prototype.toString.call(current);
		if (
			tag === "[object String]" ||
			tag === "[object Number]" ||
			tag === "[object Boolean]" ||
			tag === "[object BigInt]"
		) {
			// SAFETY: Object.prototype.toString tag verified the primitive type above.
			return current as string | number | boolean | bigint;
		}
		if (
			current instanceof Date ||
			current instanceof Error ||
			current instanceof RegExp ||
			current instanceof URL
		) {
			return current;
		}
		if (Array.isArray(current)) {
			if (seen.has(current)) return "[Circular]";
			seen.add(current);
			return current.map((item) => convert(item));
		}
		if (current instanceof Object) {
			if (seen.has(current)) return "[Circular]";
			seen.add(current);
			const result: Record<string, LogFieldValue> = {};
			for (const [key, entryValue] of Object.entries(current)) {
				result[key] = convert(entryValue);
			}
			return result;
		}
		return String(current);
	};
	return convert(value);
};

export const emitEvent = <T = unknown>(
	context: PaymentRequestContext,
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
		requestId: context.requestId,
		eventType: normalized.type,
	});

	logger.set({
		event: {
			id: normalized.id,
			type: normalized.type,
			timestamp: normalized.timestamp,
			data: toLogFieldValue(normalized.data),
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
