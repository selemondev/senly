// STRUCTURAL: encodes any IR fragment, including bigints, functions, symbols, cycles and `undefined`.
export const stable = (value: unknown, seen?: Set<object>): string => {
	if (Array.isArray(value)) {
		// Encode a revisit instead of recursing into a RangeError; the bare `<…>` token can't collide with quoted strings.
		if (seen?.has(value)) return "<circular>";
		const next = new Set(seen).add(value);
		return `[${value.map((item) => stable(item, next)).join(",")}]`;
	}
	if (value instanceof Date) {
		const timestamp = value.getTime();
		return `<date:${Number.isNaN(timestamp) ? "invalid" : timestamp}>`;
	}
	if (value && typeof value === "object") {
		if (seen?.has(value)) return "<circular>";
		const next = new Set(seen).add(value);
		return `{${Object.entries(value)
			// Code-unit order, not localeCompare, which depends on Node's ICU data and can differ across machines.
			.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
			.map(([key, item]) => `${JSON.stringify(key)}:${stable(item, next)}`)
			.join(",")}}`;
	}
	// JSON.stringify throws on bigint and drops functions and symbols, so they are encoded here.
	if (typeof value === "bigint") return `${value.toString()}n`;
	if (typeof value === "function") return "<function>";
	if (typeof value === "symbol") return String(value);
	if (value === undefined) return "undefined";
	// JSON.stringify turns NaN and infinities into `null`, which would collide with a real null.
	if (typeof value === "number" && !Number.isFinite(value)) {
		return `<${String(value)}>`;
	}
	return JSON.stringify(value) ?? "undefined";
};
