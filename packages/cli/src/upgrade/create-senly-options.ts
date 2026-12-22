export interface ObjectPropertySpan {
	key: string;
	keyStart: number;
	keyEnd: number;
	propStart: number;
	propEnd: number;
	valueStart: number;
	valueEnd: number;
	shorthand: boolean;
	stringLiteralValue: string | null;
	hasTrailingComma: boolean;
	commaEnd: number;
	prevCommaPos: number | null;
}

export interface OptionsCall {
	openBrace: number;
	closeBrace: number;
	properties: ObjectPropertySpan[];
	hasUnknownKeys: boolean;
}

const isIdentStart = (char: string): boolean => /[A-Za-z_$]/.test(char);
const isIdentPart = (char: string): boolean => /[A-Za-z0-9_$]/.test(char);

const skipWhitespaceAndComments = (source: string, index: number): number => {
	let pos = index;
	while (pos < source.length) {
		const ch = source[pos];
		const next = source[pos + 1];
		if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
			pos += 1;
			continue;
		}
		if (ch === "/" && next === "/") {
			pos += 2;
			while (pos < source.length && source[pos] !== "\n") pos += 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			pos += 2;
			while (
				pos < source.length &&
				!(source[pos] === "*" && source[pos + 1] === "/")
			) {
				pos += 1;
			}
			pos = Math.min(source.length, pos + 2);
			continue;
		}
		break;
	}
	return pos;
};

const skipString = (source: string, start: number): number => {
	const quote = source[start];
	let pos = start + 1;
	while (pos < source.length) {
		const ch = source[pos];
		if (ch === "\\") {
			pos += 2;
			continue;
		}
		if (ch === quote) return pos + 1;
		pos += 1;
	}
	return source.length;
};

const skipTemplateLiteral = (source: string, start: number): number => {
	let pos = start + 1;
	while (pos < source.length) {
		const ch = source[pos];
		if (ch === "\\") {
			pos += 2;
			continue;
		}
		if (ch === "`") return pos + 1;
		if (ch === "$" && source[pos + 1] === "{") {
			pos = skipBalanced(source, pos + 1, "{", "}");
			continue;
		}
		pos += 1;
	}
	return source.length;
};

const skipBalanced = (
	source: string,
	start: number,
	open: string,
	close: string,
): number => {
	let depth = 0;
	let pos = start;
	while (pos < source.length) {
		const ch = source[pos];
		const next = source[pos + 1];
		if (ch === "/" && next === "/") {
			pos += 2;
			while (pos < source.length && source[pos] !== "\n") pos += 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			pos += 2;
			while (
				pos < source.length &&
				!(source[pos] === "*" && source[pos + 1] === "/")
			) {
				pos += 1;
			}
			pos = Math.min(source.length, pos + 2);
			continue;
		}
		if (ch === "'" || ch === '"') {
			pos = skipString(source, pos);
			continue;
		}
		if (ch === "`") {
			pos = skipTemplateLiteral(source, pos);
			continue;
		}
		if (ch === open) {
			depth += 1;
		} else if (ch === close) {
			depth -= 1;
			if (depth === 0) return pos + 1;
		}
		pos += 1;
	}
	return source.length;
};

const readStringLiteral = (
	source: string,
	start: number,
): { value: string; end: number } | null => {
	const quote = source[start];
	if (quote !== "'" && quote !== '"' && quote !== "`") return null;
	if (quote === "`") {
		const end = skipTemplateLiteral(source, start);
		const inner = source.slice(start + 1, end - 1);
		if (inner.includes("${")) return null;
		return { value: inner, end };
	}
	const end = skipString(source, start);
	return { value: source.slice(start + 1, end - 1), end };
};

const readStaticStringValue = (
	source: string,
	valueStart: number,
	valueEnd: number,
): string | null => {
	let start = valueStart;
	let end = valueEnd;
	while (source[start] === "(" && source[end - 1] === ")") {
		const afterParen = skipBalanced(source, start, "(", ")");
		if (afterParen !== end) break;
		start = skipWhitespaceAndComments(source, start + 1);
		end = trimTrailingEnd(source, start, end - 1);
	}
	const literal = readStringLiteral(source, start);
	if (literal === null) return null;
	const tailStart = skipWhitespaceAndComments(source, literal.end);
	if (tailStart >= end) return literal.value;
	const tail = source.slice(tailStart, end);
	if (/^(?:as|satisfies)\b/.test(tail)) return literal.value;
	return null;
};

const parseObjectProperties = (
	source: string,
	openBrace: number,
	closeBrace: number,
): OptionsCall => {
	const properties: ObjectPropertySpan[] = [];
	let hasUnknownKeys = false;
	let pos = openBrace + 1;
	let prevCommaPos: number | null = null;

	const advancePastSkipped = (from: number): void => {
		hasUnknownKeys = true;
		pos = scanPropertyEnd(source, from, closeBrace);
		if (source[pos] === ",") {
			prevCommaPos = pos;
			pos += 1;
		} else {
			prevCommaPos = null;
		}
	};

	while (pos < closeBrace) {
		pos = skipWhitespaceAndComments(source, pos);
		if (pos >= closeBrace) break;
		if (source[pos] === ",") {
			prevCommaPos = pos;
			pos += 1;
			continue;
		}

		const propStart = pos;
		const leadingComma = prevCommaPos;

		if (source.slice(pos, pos + 3) === "...") {
			advancePastSkipped(pos + 3);
			continue;
		}

		let key: string | null = null;
		let keyEnd = pos;
		const ch = source[pos] ?? "";
		if (ch === "'" || ch === '"') {
			const parsed = readStringLiteral(source, pos);
			if (parsed !== null) {
				key = parsed.value;
				keyEnd = parsed.end;
			}
		} else if (isIdentStart(ch)) {
			keyEnd = pos + 1;
			while (keyEnd < closeBrace && isIdentPart(source[keyEnd] ?? "")) {
				keyEnd += 1;
			}
			key = source.slice(pos, keyEnd);
		} else {
			advancePastSkipped(pos);
			continue;
		}

		const afterKey = skipWhitespaceAndComments(source, keyEnd);
		if (source[afterKey] === "(") {
			advancePastSkipped(afterKey);
			continue;
		}

		if (
			source[afterKey] === "," ||
			afterKey >= closeBrace ||
			source[afterKey] === "}"
		) {
			const hasTrailingComma = source[afterKey] === ",";
			const commaEnd = hasTrailingComma ? afterKey + 1 : keyEnd;
			if (key !== null) {
				properties.push({
					key,
					keyStart: propStart,
					keyEnd,
					propStart,
					propEnd: keyEnd,
					valueStart: propStart,
					valueEnd: keyEnd,
					shorthand: true,
					stringLiteralValue: null,
					hasTrailingComma,
					commaEnd,
					prevCommaPos: leadingComma,
				});
			}
			prevCommaPos = hasTrailingComma ? afterKey : null;
			pos = hasTrailingComma ? afterKey + 1 : afterKey;
			continue;
		}

		if (source[afterKey] !== ":") {
			advancePastSkipped(afterKey);
			continue;
		}

		const valueStart = skipWhitespaceAndComments(source, afterKey + 1);
		const valueEnd = trimTrailingEnd(
			source,
			valueStart,
			scanPropertyEnd(source, valueStart, closeBrace),
		);
		const afterValue = skipWhitespaceAndComments(source, valueEnd);
		const hasTrailingComma = source[afterValue] === ",";
		const commaEnd = hasTrailingComma ? afterValue + 1 : valueEnd;
		const stringLiteralValue = readStaticStringValue(
			source,
			valueStart,
			valueEnd,
		);

		if (key !== null) {
			properties.push({
				key,
				keyStart: propStart,
				keyEnd,
				propStart,
				propEnd: valueEnd,
				valueStart,
				valueEnd,
				shorthand: false,
				stringLiteralValue,
				hasTrailingComma,
				commaEnd,
				prevCommaPos: leadingComma,
			});
		}
		prevCommaPos = hasTrailingComma ? afterValue : null;
		pos = hasTrailingComma ? afterValue + 1 : afterValue;
	}

	return { openBrace, closeBrace, properties, hasUnknownKeys };
};

const scanPropertyEnd = (
	source: string,
	start: number,
	limit: number,
): number => {
	let pos = start;
	while (pos < limit) {
		const ch = source[pos];
		const next = source[pos + 1];
		if (ch === "/" && next === "/") {
			pos += 2;
			while (pos < limit && source[pos] !== "\n") pos += 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			pos += 2;
			while (pos < limit && !(source[pos] === "*" && source[pos + 1] === "/")) {
				pos += 1;
			}
			pos = Math.min(limit, pos + 2);
			continue;
		}
		if (ch === "'" || ch === '"') {
			pos = Math.min(limit, skipString(source, pos));
			continue;
		}
		if (ch === "`") {
			pos = Math.min(limit, skipTemplateLiteral(source, pos));
			continue;
		}
		if (ch === "{") {
			pos = Math.min(limit, skipBalanced(source, pos, "{", "}"));
			continue;
		}
		if (ch === "[") {
			pos = Math.min(limit, skipBalanced(source, pos, "[", "]"));
			continue;
		}
		if (ch === "(") {
			pos = Math.min(limit, skipBalanced(source, pos, "(", ")"));
			continue;
		}
		if (ch === ",") return pos;
		pos += 1;
	}
	return limit;
};

const trimTrailingEnd = (
	source: string,
	start: number,
	end: number,
): number => {
	let pos = end;
	while (pos > start) {
		const ch = source[pos - 1];
		if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
			pos -= 1;
			continue;
		}
		break;
	}
	return pos;
};

const previousSignificantChar = (
	source: string,
	index: number,
): string | null => {
	let pos = index - 1;
	while (pos >= 0) {
		const ch = source[pos];
		if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
			pos -= 1;
			continue;
		}
		return ch ?? null;
	}
	return null;
};

export const findCreateSenlyCalls = (source: string): OptionsCall[] =>
	findOptionsCalls(source, "createSenly");

export const findOptionsCalls = (
	source: string,
	name: string,
): OptionsCall[] => {
	const calls: OptionsCall[] = [];
	let pos = 0;

	while (pos < source.length) {
		const ch = source[pos] ?? "";
		const next = source[pos + 1];

		if (ch === "/" && next === "/") {
			pos += 2;
			while (pos < source.length && source[pos] !== "\n") pos += 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			pos += 2;
			while (
				pos < source.length &&
				!(source[pos] === "*" && source[pos + 1] === "/")
			) {
				pos += 1;
			}
			pos = Math.min(source.length, pos + 2);
			continue;
		}
		if (ch === "'" || ch === '"') {
			pos = skipString(source, pos);
			continue;
		}
		if (ch === "`") {
			pos = skipTemplateLiteral(source, pos);
			continue;
		}

		if (isIdentStart(ch)) {
			const start = pos;
			pos += 1;
			while (pos < source.length && isIdentPart(source[pos] ?? "")) pos += 1;
			if (source.slice(start, pos) !== name) continue;
			if (previousSignificantChar(source, start) === ".") continue;

			let cursor = skipWhitespaceAndComments(source, pos);
			if (source[cursor] === "<") {
				cursor = skipBalanced(source, cursor, "<", ">");
				cursor = skipWhitespaceAndComments(source, cursor);
			}
			if (source[cursor] !== "(") continue;

			const openBrace = skipWhitespaceAndComments(source, cursor + 1);
			if (source[openBrace] !== "{") continue;

			const afterClose = skipBalanced(source, openBrace, "{", "}");
			const closeBrace = afterClose - 1;
			if (source[closeBrace] !== "}") continue;

			calls.push(parseObjectProperties(source, openBrace, closeBrace));
			pos = afterClose;
			continue;
		}

		pos += 1;
	}

	return calls;
};

export const lineNumberAt = (source: string, index: number): number => {
	let line = 1;
	for (let i = 0; i < index && i < source.length; i += 1) {
		if (source[i] === "\n") line += 1;
	}
	return line;
};
