const isObject = (value: unknown): value is object =>
	Object(value) === value && !(value instanceof Function);

const isBigInt = (value: unknown): value is bigint =>
	Object(value) !== value &&
	Object.prototype.toString.call(value) === "[object BigInt]";

const isSymbol = (value: unknown): value is symbol =>
	Object(value) !== value &&
	Object.prototype.toString.call(value) === "[object Symbol]";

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
	if (isObject(value)) {
		if (seen?.has(value)) return "<circular>";
		const next = new Set(seen).add(value);
		return `{${Object.entries(value)
			// Code-unit order, not localeCompare, which depends on Node's ICU data and can differ across machines.
			.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
			.map(([key, item]) => `${JSON.stringify(key)}:${stable(item, next)}`)
			.join(",")}}`;
	}
	// JSON.stringify throws on bigint and drops functions and symbols, so they are encoded here.
	if (isBigInt(value)) return `${value.toString()}n`;
	if (value instanceof Function) return "<function>";
	if (isSymbol(value)) return String(value);
	if (value === undefined) return "undefined";
	// JSON.stringify turns NaN and infinities into `null`, which would collide with a real null.
	if (Number.isNaN(value) || value === Infinity || value === -Infinity) {
		return `<${String(value)}>`;
	}
	return JSON.stringify(value) ?? "undefined";
};
