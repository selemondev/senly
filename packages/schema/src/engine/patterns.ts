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
	anchoredAtEnd: boolean;
	literal: string;
}

/** Parses the only regex form both engines can lower: one escaped literal substring, optionally anchored at either end. */
export const parsePortableRegexPattern = (
	pattern: string,
): PortableRegexPattern | undefined => {
	if (!isPortableSqlText(pattern) || pattern.length === 0) return undefined;
	const anchoredAtStart = pattern.startsWith("^");
	let index = anchoredAtStart ? 1 : 0;
	if (index === pattern.length) return undefined;

	let literal = "";
	let anchoredAtEnd = false;
	for (; index < pattern.length; index += 1) {
		const character = pattern[index] as string;
		if (character === "\\") {
			const escaped = pattern[index + 1];
			if (!escaped || !REGEX_META.includes(escaped)) return undefined;
			literal += escaped;
			index += 1;
			continue;
		}
		if (character === "$" && index === pattern.length - 1 && literal !== "") {
			anchoredAtEnd = true;
			continue;
		}
		if (REGEX_META.includes(character)) return undefined;
		literal += character;
	}
	return { anchoredAtStart, anchoredAtEnd, literal };
};

/** Escape a literal for a LIKE expression that declares `ESCAPE '!'`. */
export const escapeLikeLiteral = (value: string): string =>
	value.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_");
