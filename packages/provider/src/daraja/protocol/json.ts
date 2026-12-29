import type { JSONType as JsonValue } from "zod";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function readDarajaBody<T>(
	bytes: Uint8Array,
	parse: (value: JsonValue) => T,
): T {
	const payload: JsonValue = JSON.parse(
		decoder.decode(bytes),
		(key, value, context?: { source?: string }) => {
			if (
				(key === "Value" || key === "amount" || key === "TransAmount") &&
				Number.isFinite(value)
			)
				return context?.source ?? String(value);
			return value;
		},
	);
	return parse(payload);
}
