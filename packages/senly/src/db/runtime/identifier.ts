const JS_RESERVED_WORDS = new Set([
	"await",
	"break",
	"case",
	"catch",
	"class",
	"const",
	"continue",
	"debugger",
	"default",
	"delete",
	"do",
	"else",
	"enum",
	"export",
	"extends",
	"false",
	"finally",
	"for",
	"function",
	"if",
	"import",
	"in",
	"instanceof",
	"let",
	"new",
	"null",
	"return",
	"super",
	"switch",
	"this",
	"throw",
	"true",
	"try",
	"typeof",
	"var",
	"void",
	"while",
	"with",
	"yield",
	"implements",
	"interface",
	"package",
	"private",
	"protected",
	"public",
	"static",
	"undefined",
	"NaN",
	"Infinity",
	"globalThis",
]);

export const isValidJsIdentifier = (value: string): boolean =>
	/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) && !JS_RESERVED_WORDS.has(value);

/** Converts a snake/kebab-case name to a camelCase JS identifier; empty input becomes "table", a leading digit gets "_". */
export const toCamelIdentifier = (value: string): string => {
	if (!value || value.trim().length === 0) return "table";

	const hasLeadingUnderscore = value.startsWith("_");

	const parts = value.split(/[^A-Za-z0-9_$]+|(?<=.)_+/g).filter(Boolean);

	if (parts.length === 0) return "table";

	const segments = parts.map((part, index) => {
		const normalized =
			index === 0
				? part.replace(/^[^A-Za-z_$]+/, "")
				: part.replace(/^[^A-Za-z_$]+/, "");
		if (!normalized) return part;
		if (index === 0)
			return `${normalized[0]?.toLowerCase() ?? ""}${normalized.slice(1)}`;
		return `${normalized[0]?.toUpperCase() ?? ""}${normalized.slice(1)}`;
	});

	let result = segments.join("");

	if (!result) return "table";
	if (/^[0-9]/.test(result)) result = `_${result}`;

	if (hasLeadingUnderscore && !result.startsWith("_")) result = `_${result}`;

	return result;
};

/** Returns a valid identifier for `preferred`, suffixed 2, 3, … on collision, and adds it to `used`. */
export const uniqueIdentifier = (
	preferred: string,
	used: Set<string>,
): string => {
	let base = isValidJsIdentifier(preferred)
		? preferred
		: toCamelIdentifier(preferred);

	if (JS_RESERVED_WORDS.has(preferred) || JS_RESERVED_WORDS.has(base)) {
		base = `_${preferred}`;
	}

	if (!base || !isValidJsIdentifier(base)) {
		base = "table";
	}

	let candidate = base;
	let index = 2;
	while (used.has(candidate)) {
		candidate = `${base}${index}`;
		index += 1;
	}
	used.add(candidate);
	return candidate;
};
