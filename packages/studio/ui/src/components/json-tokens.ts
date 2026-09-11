export type JsonTokenKind =
	| "key"
	| "string"
	| "number"
	| "boolean"
	| "null"
	| "punctuation"
	| "plain";

export type JsonToken = { kind: JsonTokenKind; text: string };

const WORDS: Record<string, JsonTokenKind> = {
	true: "boolean",
	false: "boolean",
	null: "null",
};

/**
 * Scans, never parses. Studio prints values it did not produce — a merchant's
 * metadata column, a driver's error body — so malformed input has to come back
 * as plain text rather than an exception. Concatenating the tokens always
 * reproduces the source exactly, which is the property the test pins.
 *
 * A quoted run is a key when the next non-space character is a colon. That one
 * lookahead is why this is a scanner and not a pile of regexes.
 */
export const tokenizeJson = (source: string): JsonToken[] => {
	const tokens: JsonToken[] = [];
	let index = 0;

	const peekIsColon = (from: number): boolean => {
		let cursor = from;
		while (cursor < source.length && /\s/.test(source[cursor] ?? "")) cursor++;
		return source[cursor] === ":";
	};

	while (index < source.length) {
		const char = source[index] ?? "";

		if (char === '"') {
			let cursor = index + 1;
			while (cursor < source.length) {
				if (source[cursor] === "\\") {
					cursor += 2;
					continue;
				}
				if (source[cursor] === '"') break;
				cursor++;
			}
			const end = Math.min(cursor + 1, source.length);
			const text = source.slice(index, end);
			tokens.push({ kind: peekIsColon(end) ? "key" : "string", text });
			index = end;
			continue;
		}

		if (/[{}[\],:]/.test(char)) {
			tokens.push({ kind: "punctuation", text: char });
			index += 1;
			continue;
		}

		if (/[-\d]/.test(char)) {
			const match = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(source.slice(index));
			if (match !== null) {
				tokens.push({ kind: "number", text: match[0] });
				index += match[0].length;
				continue;
			}
		}

		const word = /^(true|false|null)/.exec(source.slice(index));
		if (word !== null) {
			tokens.push({ kind: WORDS[word[0]] ?? "plain", text: word[0] });
			index += word[0].length;
			continue;
		}

		const run = /^\s+|^[^"{}[\],:\s]+|^./.exec(source.slice(index));
		const text = run?.[0] ?? char;
		tokens.push({ kind: "plain", text });
		index += text.length;
	}

	return tokens;
};
