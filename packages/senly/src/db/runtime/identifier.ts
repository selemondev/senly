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

/**
 * Convert a name (snake_case, kebab-case, etc.) to a camelCase JS identifier. Empty
 * input becomes 'table' and a result starting with a digit gets a '_' prefix.
 */
export const toCamelIdentifier = (value: string): string => {
	if (!value || value.trim().length === 0) return "table";

	const hasLeadingUnderscore = value.startsWith("_");

	// Split on non-alphanumeric/underscore/dollar characters and consecutive underscores
	const parts = value.split(/[^A-Za-z0-9_$]+|(?<=.)_+/g).filter(Boolean);

	if (parts.length === 0) return "table";

	const segments = parts.map((part, index) => {
		const normalized =
			index === 0
				? part.replace(/^[^A-Za-z_$]+/, "")
				: part.replace(/^[^A-Za-z_$]+/, "");
		if (!normalized) return part; // keep numeric segments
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

/**
 * Generate a unique JS identifier from a preferred name, appending 2, 3, … on
 * collision, and record it in `used`.
 */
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
