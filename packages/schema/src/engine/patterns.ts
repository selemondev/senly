const REGEX_META = ".^$|?*+()[]{}\\";

/** PostgreSQL UTF-8 text excludes NUL and malformed UTF-16 input. */
export const isPortableSqlText = (value: string): boolean => {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code === 0) return false;
		if (code >= 0xd800 && code <= 0xdbff) {
			if (index + 1 >= value.length) return false;
			const next = value.charCodeAt(index + 1);
			if (next < 0xdc00 || next > 0xdfff) return false;
			index += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			return false;
		}
	}
	return true;
};

export interface PortableRegexPattern {
	anchoredAtStart: boolean;
	literal: string;
}

/** Parses the only regex form both engines can lower: one escaped literal substring, optionally start-anchored. */
export const parsePortableRegexPattern = (
	pattern: string,
): PortableRegexPattern | undefined => {
	if (!isPortableSqlText(pattern) || pattern.length === 0) return undefined;
	const anchoredAtStart = pattern.startsWith("^");
	let index = anchoredAtStart ? 1 : 0;
	if (index === pattern.length) return undefined;

	let literal = "";
	for (; index < pattern.length; index += 1) {
		const character = pattern.charAt(index);
		if (character === "\\") {
			const escaped = pattern[index + 1];
			if (!escaped || !REGEX_META.includes(escaped)) return undefined;
			literal += escaped;
			index += 1;
			continue;
		}
		if (REGEX_META.includes(character)) return undefined;
		literal += character;
	}
	return { anchoredAtStart, literal };
};

export interface PortableRegexClass {
	ranges: readonly (readonly [string, string])[];
	min: number;
	max: number;
}

const MAX_CLASS_REPEAT = 255;
const CLASS_CHARACTER = /^[A-Za-z0-9]$/;

/** Parses a fully anchored run of ASCII letter/digit classes with fixed repeats, such as `^[A-Z]{3}$`. */
export const parsePortableRegexClassPattern = (
	pattern: string,
): readonly PortableRegexClass[] | undefined => {
	if (!pattern.startsWith("^") || !pattern.endsWith("$")) return undefined;
	const body = pattern.slice(1, -1);
	const classes: PortableRegexClass[] = [];
	const piece = /\[([A-Za-z0-9-]+)\]\{(\d{1,3})(?:,(\d{1,3}))?\}/y;
	let index = 0;
	while (index < body.length) {
		piece.lastIndex = index;
		const match = piece.exec(body);
		if (!match) return undefined;
		index = piece.lastIndex;
		const members = match[1];
		if (members === undefined) return undefined;
		const min = Number(match[2]);
		const max = match[3] === undefined ? min : Number(match[3]);
		if (min < 1 || max < min || max > MAX_CLASS_REPEAT) return undefined;
		const ranges: [string, string][] = [];
		for (let at = 0; at < members.length;) {
			const from = members.charAt(at);
			if (!CLASS_CHARACTER.test(from)) return undefined;
			if (members[at + 1] === "-") {
				const to = members[at + 2];
				if (to === undefined || !CLASS_CHARACTER.test(to)) return undefined;
				const family = ["AZ", "az", "09"].find(
					(bounds) => from >= bounds[0]! && from <= bounds[1]!,
				);
				if (!family || to < from || to > family[1]!) return undefined;
				ranges.push([from, to]);
				at += 3;
			} else {
				ranges.push([from, from]);
				at += 1;
			}
		}
		classes.push({ ranges, min, max });
	}
	return classes.length === 0 ? undefined : classes;
};

export const isPortableRegexPattern = (pattern: string): boolean =>
	parsePortableRegexPattern(pattern) !== undefined ||
	parsePortableRegexClassPattern(pattern) !== undefined;

/** Escape a literal for a LIKE expression that declares `ESCAPE '!'`. */
export const escapeLikeLiteral = (value: string): string =>
	value.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_");
