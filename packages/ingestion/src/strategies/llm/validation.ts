export function isTokenCount(value: unknown): value is number {
	return Number.isSafeInteger(value) && Number(value) >= 0;
}

export function isMethod(value: unknown): value is (...args: never[]) => void {
	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- SDK methods can come from another JavaScript realm.
	return typeof value === "function";
}

export function isModelLabel(value: unknown): value is string {
	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- JavaScript callers can supply non-string model identifiers.
	return typeof value === "string";
}

export function isRecord(value: unknown): value is object {
	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- SDK resources can come from another JavaScript realm.
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
