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

/**
 * Check if a string is a valid JS identifier that is not a reserved word.
 */
export const isValidJsIdentifier = (value: string): boolean =>
	/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) && !JS_RESERVED_WORDS.has(value);

/**
 * Convert a name (snake_case, kebab-case, etc.) to a camelCase JS identifier.
 *
 * Edge cases:
 * - Empty string → 'table'
 * - All-numeric string → prefix with '_'
 * - Leading underscores → preserve first underscore, strip rest
 * - Consecutive separators → treated as one separator
 * - Already valid camelCase → return unchanged
 */
export const toCamelIdentifier = (value: string): string => {
	if (!value || value.trim().length === 0) return "table";

	// Preserve a leading underscore if present
	const hasLeadingUnderscore = value.startsWith("_");

	// Split on non-alphanumeric/underscore/dollar characters and consecutive underscores
	const parts = value.split(/[^A-Za-z0-9_$]+|(?<=.)_+/g).filter(Boolean);

	if (parts.length === 0) return "table";

	const segments = parts.map((part, index) => {
		// Strip leading non-alpha/$/_ chars from each segment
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

	// If result is empty or starts with digit, prefix
	if (!result) return "table";
	if (/^[0-9]/.test(result)) result = `_${result}`;

	// Restore leading underscore if original had one and result doesn't already have one
	if (hasLeadingUnderscore && !result.startsWith("_")) result = `_${result}`;

	return result;
};

/**
 * Generate a unique JS identifier from a preferred name.
 *
 * 1. Normalise via toCamelIdentifier
 * 2. If reserved → prefix with '_'
 * 3. If already used → append 2, 3, etc.
 * 4. Add to used set
 */
export const uniqueIdentifier = (
	preferred: string,
	used: Set<string>,
): string => {
	// First check if preferred is already a valid identifier (before normalizing)
	let base = isValidJsIdentifier(preferred)
		? preferred
		: toCamelIdentifier(preferred);

	// Guard against reserved words (check original preferred AND normalized base)
	if (JS_RESERVED_WORDS.has(preferred) || JS_RESERVED_WORDS.has(base)) {
		base = `_${preferred}`;
	}

	// Guard against empty/invalid result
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
