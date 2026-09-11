// STRUCTURAL: the structural encoding duplicate detection keys on, over
// whatever IR fragment a caller wants identity over; it has to encode bigints,
// functions, symbols, cycles, and `undefined`, which no JSON-shaped domain type
// of this package admits.
export const stable = (value: unknown, seen?: Set<object>): string => {
	if (Array.isArray(value)) {
		// A cyclic structure would recurse into a RangeError, which is a crash,
		// not a comparison. Encode the revisit instead; the bare `<…>` tokens
		// cannot collide with any encoded string, which JSON.stringify quotes.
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
			// Code-unit order, NOT localeCompare: the latter depends on the ICU data
			// Node was built with, so it can order two keys differently on two
			// machines and quietly change what "same shape" means.
			.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
			.map(([key, item]) => `${JSON.stringify(key)}:${stable(item, next)}`)
			.join(",")}}`;
	}
	// `JSON.stringify` throws on bigint and returns `undefined` for functions and
	// symbols; both are encoded here instead so a comparison can never crash on
	// a value someone put in `metadata`.
	if (typeof value === "bigint") return `${value.toString()}n`;
	if (typeof value === "function") return "<function>";
	if (typeof value === "symbol") return String(value);
	if (value === undefined) return "undefined";
	// NaN and the infinities serialise to `null` through JSON.stringify, which
	// would collide with a real null — encode them distinctly.
	if (typeof value === "number" && !Number.isFinite(value)) {
		return `<${String(value)}>`;
	}
	return JSON.stringify(value) ?? "undefined";
};
