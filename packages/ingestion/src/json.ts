import type { JsonValue } from "./types";

export const parseJson = (text: string): JsonValue | undefined => {
	try {
		const parsed: JsonValue = JSON.parse(text);
		return parsed;
	} catch {
		return undefined;
	}
};

export const valueAt = (json: JsonValue | undefined, path: string) => {
	let current = json;
	for (const key of path.split(".")) {
		if (
			!(current instanceof Object) ||
			Array.isArray(current) ||
			!Object.hasOwn(current, key)
		) {
			return undefined;
		}
		current = current[key];
	}
	return current;
};

export const numberOf = (value: JsonValue | undefined) =>
	Number.isFinite(value) ? Number(value) : undefined;

export const textOf = (value: JsonValue | undefined) =>
	value === undefined ||
	value === null ||
	value instanceof Object ||
	value === ""
		? undefined
		: String(value);
