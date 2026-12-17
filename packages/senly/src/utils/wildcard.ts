const escapeRegExpChar = (char: string) => {
	if (
		char === "-" ||
		char === "^" ||
		char === "$" ||
		char === "+" ||
		char === "." ||
		char === "(" ||
		char === ")" ||
		char === "|" ||
		char === "[" ||
		char === "]" ||
		char === "{" ||
		char === "}" ||
		char === "*" ||
		char === "?" ||
		char === "\\"
	) {
		return `\\${char}`;
	} else {
		return char;
	}
};

const escapeRegExpString = (str: string) => {
	let result = "";
	for (let i = 0; i < str.length; i++) {
		result += escapeRegExpChar(str[i]!);
	}
	return result;
};

const transform = (
	pattern: string | string[],
	separator: string | boolean = true,
): string => {
	if (Array.isArray(pattern)) {
		const regExpPatterns = pattern.map((p) => `^${transform(p, separator)}$`);
		return `(?:${regExpPatterns.join("|")})`;
	}

	let separatorSplitter = "";
	let separatorMatcher = "";
	let wildcard = ".";

	if (separator === true) {
		separatorSplitter = "/";
		separatorMatcher = "[/\\\\]";
		wildcard = "[^/\\\\]";
	} else if (separator) {
		separatorSplitter = separator;
		separatorMatcher = escapeRegExpString(separatorSplitter);

		if (separatorMatcher.length > 1) {
			separatorMatcher = `(?:${separatorMatcher})`;
			wildcard = `((?!${separatorMatcher}).)`;
		} else {
			wildcard = `[^${separatorMatcher}]`;
		}
	}

	const requiredSeparator = separator ? `${separatorMatcher}+?` : "";
	const optionalSeparator = separator ? `${separatorMatcher}*?` : "";

	const segments = separator ? pattern.split(separatorSplitter) : [pattern];
	let result = "";

	for (let s = 0; s < segments.length; s++) {
		const segment = segments[s]!;
		const nextSegment = segments[s + 1]!;
		let currentSeparator = "";

		if (!segment && s > 0) {
			continue;
		}

		if (separator) {
			if (s === segments.length - 1) {
				currentSeparator = optionalSeparator;
			} else if (nextSegment !== "**") {
				currentSeparator = requiredSeparator;
			} else {
				currentSeparator = "";
			}
		}

		if (separator && segment === "**") {
			if (currentSeparator) {
				result += s === 0 ? "" : currentSeparator;
				result += `(?:${wildcard}*?${currentSeparator})*?`;
			}
			continue;
		}

		for (let c = 0; c < segment.length; c++) {
			const char = segment[c]!;

			if (char === "\\") {
				if (c < segment.length - 1) {
					result += escapeRegExpChar(segment[c + 1]!);
					c++;
				}
			} else if (char === "?") {
				result += wildcard;
			} else if (char === "*") {
				result += `${wildcard}*?`;
			} else {
				result += escapeRegExpChar(char);
			}
		}

		result += currentSeparator;
	}

	return result;
};

interface WildcardMatchOptions {
	separator?: string | boolean;
	flags?: string;
}

interface isMatch {
	(sample: string): boolean;
	regexp: RegExp;
	pattern: string | string[];
	options: WildcardMatchOptions;
}

type WildcardInputValue =
	| string
	| boolean
	| string[]
	| WildcardMatchOptions
	| undefined;

const valueTag = (value: WildcardInputValue): string =>
	Object.prototype.toString.call(value);

const isStringValue = (value: WildcardInputValue): value is string =>
	valueTag(value) === "[object String]";

const isBooleanValue = (value: WildcardInputValue): value is boolean =>
	valueTag(value) === "[object Boolean]";

const describeValueType = (value: WildcardInputValue): string =>
	valueTag(value).slice(8, -1).toLowerCase();

const isMatch = (regexp: RegExp, sample: string) => {
	if (!isStringValue(sample)) {
		throw new TypeError(
			`Sample must be a string, but ${describeValueType(sample)} given`,
		);
	}

	return regexp.test(sample);
};

function wildcardMatch(
	pattern: string | string[],
	options?: string | boolean | WildcardMatchOptions,
) {
	if (!isStringValue(pattern) && !Array.isArray(pattern)) {
		throw new TypeError(
			`The first argument must be a single pattern string or an array of patterns, but ${describeValueType(pattern)} given`,
		);
	}

	if (isStringValue(options) || isBooleanValue(options)) {
		options = { separator: options };
	}

	if (
		arguments.length === 2 &&
		!(
			typeof options === "undefined" ||
			(options instanceof Object &&
				!(options instanceof Function) &&
				!Array.isArray(options))
		)
	) {
		throw new TypeError(
			`The second argument must be an options object or a string/boolean separator, but ${describeValueType(options)} given`,
		);
	}

	options = options || {};

	if (options.separator === "\\") {
		throw new Error(
			"\\ is not a valid separator because it is used for escaping. Try setting the separator to `true` instead",
		);
	}

	const regexpPattern = transform(pattern, options.separator);
	const regexp = new RegExp(`^${regexpPattern}$`, options.flags);

	const fn: isMatch = Object.assign(
		(sample: string) => isMatch(regexp, sample),
		{ options, pattern, regexp },
	);
	return fn;
}

export { wildcardMatch };
