import type { Dialect } from "../ir.js";

type Node =
	| { kind: "column"; name: string }
	| { kind: "text"; value: string }
	| { kind: "number"; value: string }
	| { kind: "boolean"; value: boolean }
	| { kind: "null" }
	| { kind: "list"; items: Node[] }
	| { kind: "call"; name: string; args: Node[] }
	| { kind: "compare"; operator: string; left: Node; right: Node }
	| { kind: "set"; negated: boolean; operand: Node; values: Node[] }
	| { kind: "like"; operand: Node; pattern: Node; escape: Node | null }
	| { kind: "null-test"; negated: boolean; operand: Node }
	| { kind: "not"; operand: Node }
	| { kind: "logical"; operator: "and" | "or"; items: Node[] };

type Token =
	| { type: "word"; value: string }
	| { type: "name"; value: string }
	| { type: "text"; value: string }
	| { type: "number"; value: string }
	| { type: "symbol"; value: string };

const SYMBOLS = [
	"!~~*",
	"~~*",
	"!~~",
	"!~*",
	"~*",
	"<>",
	"!=",
	"<=",
	">=",
	"::",
	"~~",
	"!~",
	"=",
	"<",
	">",
	"~",
	"(",
	")",
	"[",
	"]",
	",",
	".",
	"-",
];

const tokenize = (source: string): Token[] => {
	const tokens: Token[] = [];
	let position = 0;
	const quoted = (close: string): string => {
		let value = "";
		position += 1;
		while (position < source.length) {
			const char = source[position] as string;
			if (char === close) {
				if (source[position + 1] === close) {
					value += close;
					position += 2;
					continue;
				}
				position += 1;
				return value;
			}
			value += char;
			position += 1;
		}
		throw new Error("unterminated quote");
	};
	while (position < source.length) {
		const char = source[position] as string;
		if (/\s/.test(char)) {
			position += 1;
			continue;
		}
		if (char === "'") {
			tokens.push({ type: "text", value: quoted("'") });
			continue;
		}
		if (char === '"' || char === "`") {
			tokens.push({ type: "name", value: quoted(char) });
			continue;
		}
		const number = /^\d+(?:\.\d+)?/.exec(source.slice(position));
		if (number) {
			tokens.push({ type: "number", value: number[0] });
			position += number[0].length;
			continue;
		}
		const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(source.slice(position));
		if (word) {
			position += word[0].length;
			// A MySQL character set introducer (`_utf8mb4'x'`) belongs to the literal after it.
			if (/^_[a-z0-9]+$/i.test(word[0]) && source[position] === "'") continue;
			tokens.push({ type: "word", value: word[0] });
			continue;
		}
		const symbol = SYMBOLS.find((entry) => source.startsWith(entry, position));
		if (!symbol) throw new Error(`unexpected "${char}"`);
		tokens.push({ type: "symbol", value: symbol });
		position += symbol.length;
	}
	return tokens;
};

const KEYWORDS: Record<string, true> = {
	and: true,
	or: true,
	not: true,
	is: true,
	null: true,
	in: true,
	like: true,
	escape: true,
	any: true,
	all: true,
	array: true,
	true: true,
	false: true,
	regexp: true,
	rlike: true,
};

const COMPARISONS: Record<string, true> = {
	"=": true,
	"<>": true,
	"!=": true,
	"<": true,
	"<=": true,
	">": true,
	">=": true,
};
const PATTERN_OPERATORS: Record<string, true> = {
	"~": true,
	"~*": true,
	"!~": true,
	"!~*": true,
};

const parse = (source: string): Node => {
	const tokens = tokenize(source);
	let position = 0;
	const peek = (offset = 0): Token | undefined => tokens[position + offset];
	const isWord = (token: Token | undefined, word: string): boolean =>
		token?.type === "word" && token.value.toLowerCase() === word;
	const isSymbol = (token: Token | undefined, symbol: string): boolean =>
		token?.type === "symbol" && token.value === symbol;
	const expectSymbol = (symbol: string): void => {
		if (!isSymbol(peek(), symbol)) throw new Error(`expected "${symbol}"`);
		position += 1;
	};
	const acceptWord = (word: string): boolean => {
		if (!isWord(peek(), word)) return false;
		position += 1;
		return true;
	};

	const isTypeWord = (token: Token | undefined): boolean =>
		token?.type === "name" ||
		(token?.type === "word" && KEYWORDS[token.value.toLowerCase()] !== true);

	const skipType = (): void => {
		if (!isTypeWord(peek())) throw new Error("expected a type name");
		while (isTypeWord(peek())) {
			position += 1;
			if (isSymbol(peek(), ".")) position += 1;
		}
		if (isSymbol(peek(), "(")) {
			let depth = 0;
			do {
				if (isSymbol(peek(), "(")) depth += 1;
				if (isSymbol(peek(), ")")) depth -= 1;
				position += 1;
			} while (depth > 0 && position < tokens.length);
		}
		while (isSymbol(peek(), "[") && isSymbol(peek(1), "]")) position += 2;
	};

	const list = (close: string): Node[] => {
		const items: Node[] = [];
		if (isSymbol(peek(), close)) {
			position += 1;
			return items;
		}
		for (;;) {
			items.push(or());
			if (isSymbol(peek(), ",")) {
				position += 1;
				continue;
			}
			expectSymbol(close);
			return items;
		}
	};

	const primary = (): Node => {
		const token = peek();
		if (!token) throw new Error("unexpected end");
		let node: Node;
		if (isSymbol(token, "(")) {
			position += 1;
			node = or();
			expectSymbol(")");
		} else if (isSymbol(token, "-")) {
			position += 1;
			const next = peek();
			if (next?.type !== "number") throw new Error("expected a number");
			position += 1;
			node = { kind: "number", value: `-${next.value}` };
		} else if (token.type === "number") {
			position += 1;
			node = { kind: "number", value: token.value };
		} else if (token.type === "text") {
			position += 1;
			node = { kind: "text", value: token.value };
		} else if (token.type === "name") {
			position += 1;
			node = { kind: "column", name: token.value };
		} else if (isWord(token, "true") || isWord(token, "false")) {
			position += 1;
			node = { kind: "boolean", value: isWord(token, "true") };
		} else if (isWord(token, "null")) {
			position += 1;
			node = { kind: "null" };
		} else if (isWord(token, "array") && isSymbol(peek(1), "[")) {
			position += 2;
			node = { kind: "list", items: list("]") };
		} else if (token.type === "word") {
			position += 1;
			if (isSymbol(peek(), "(")) {
				position += 1;
				const name = token.value.toLowerCase();
				const args = list(")");
				node =
					name === "regexp_like" &&
					(args.length === 2 ||
						(args.length === 3 &&
							args[2]?.kind === "text" &&
							args[2].value === "c"))
						? {
								kind: "compare",
								operator: "~",
								left: args[0] as Node,
								right: args[1] as Node,
							}
						: { kind: "call", name, args };
			} else {
				node = { kind: "column", name: token.value };
			}
		} else {
			throw new Error(`unexpected "${token.value}"`);
		}
		if (node.kind === "column" && isSymbol(peek(), ".")) {
			position += 1;
			const next = peek();
			if (next?.type !== "name" && next?.type !== "word") {
				throw new Error("expected a column name");
			}
			position += 1;
			node = { kind: "column", name: next.value };
		}
		while (isSymbol(peek(), "::")) {
			position += 1;
			skipType();
		}
		return node;
	};

	const quantified = (): Node => {
		const quantifier = peek();
		if (isWord(quantifier, "any") || isWord(quantifier, "all")) {
			position += 1;
			expectSymbol("(");
			const values = primary();
			expectSymbol(")");
			return values;
		}
		return primary();
	};

	const comparison = (): Node => {
		const left = primary();
		const token = peek();
		if (isWord(token, "is")) {
			position += 1;
			const negated = acceptWord("not");
			if (!acceptWord("null")) throw new Error("expected NULL");
			return { kind: "null-test", negated, operand: left };
		}
		const negated = isWord(token, "not") && !isWord(peek(1), "null");
		if (negated) position += 1;
		const next = peek();
		if (isWord(next, "in")) {
			position += 1;
			expectSymbol("(");
			return { kind: "set", negated, operand: left, values: list(")") };
		}
		if (isWord(next, "like")) {
			position += 1;
			const pattern = primary();
			const escape = acceptWord("escape") ? primary() : null;
			const like: Node = { kind: "like", operand: left, pattern, escape };
			return negated ? { kind: "not", operand: like } : like;
		}
		if (negated) throw new Error("expected IN or LIKE after NOT");
		if (isWord(next, "regexp") || isWord(next, "rlike")) {
			position += 1;
			return {
				kind: "compare",
				operator: "~",
				left,
				right: primary(),
			};
		}
		if (next?.type !== "symbol") return left;
		const operator = next.value;
		if (operator === "~~" || operator === "!~~") {
			position += 1;
			const right = primary();
			const like: Node =
				right.kind === "call" && right.name === "like_escape"
					? {
							kind: "like",
							operand: left,
							pattern: right.args[0] as Node,
							escape: right.args[1] ?? null,
						}
					: { kind: "like", operand: left, pattern: right, escape: null };
			return operator === "!~~" ? { kind: "not", operand: like } : like;
		}
		if (PATTERN_OPERATORS[operator] === true) {
			position += 1;
			return {
				kind: "compare",
				operator,
				left,
				right: primary(),
			};
		}
		if (COMPARISONS[operator] !== true) return left;
		position += 1;
		const normalized = operator === "!=" ? "<>" : operator;
		const right = quantified();
		if (right.kind === "list" && (normalized === "=" || normalized === "<>")) {
			return {
				kind: "set",
				negated: normalized === "<>",
				operand: left,
				values: right.items,
			};
		}
		return { kind: "compare", operator: normalized, left, right };
	};

	const not = (): Node => {
		if (isWord(peek(), "not") && !isWord(peek(1), "null")) {
			position += 1;
			return { kind: "not", operand: not() };
		}
		return comparison();
	};

	const chain = (operator: "and" | "or", next: () => Node): Node => {
		const items = [next()];
		while (acceptWord(operator)) items.push(next());
		return items.length === 1
			? (items[0] as Node)
			: { kind: "logical", operator, items };
	};
	const and = (): Node => chain("and", not);
	function or(): Node {
		return chain("or", and);
	}

	const root = or();
	if (position < tokens.length) throw new Error("unexpected trailing text");
	return root;
};

const canonical = (node: Node): string => {
	switch (node.kind) {
		case "column":
			return `col(${JSON.stringify(node.name)})`;
		case "text":
			return `text(${JSON.stringify(node.value)})`;
		case "number":
			return `number(${node.value})`;
		case "boolean":
			return `boolean(${node.value})`;
		case "null":
			return "null";
		case "list":
			return `list(${node.items.map(canonical).join(",")})`;
		case "call":
			return `call(${node.name},${node.args.map(canonical).join(",")})`;
		case "compare":
			return `compare(${node.operator},${canonical(node.left)},${canonical(node.right)})`;
		case "set": {
			const values = [...new Set(node.values.map(canonical))].sort();
			if (values.length === 1) {
				return `compare(${node.negated ? "<>" : "="},${canonical(node.operand)},${values[0]})`;
			}
			return `${node.negated ? "not-in" : "in"}(${canonical(node.operand)},${values.join(",")})`;
		}
		case "like":
			return `like(${canonical(node.operand)},${canonical(node.pattern)},${node.escape ? canonical(node.escape) : ""})`;
		case "null-test":
			return `${node.negated ? "not-null" : "null-test"}(${canonical(node.operand)})`;
		case "not": {
			const operand = node.operand;
			if (operand.kind === "null-test") {
				return canonical({ ...operand, negated: !operand.negated });
			}
			return `not(${canonical(operand)})`;
		}
		case "logical":
			return `${node.operator}(${terms(node, true).join(",")})`;
	}
};

const terms = (node: Node, keepOperator: boolean): string[] => {
	if (node.kind !== "logical" || (!keepOperator && node.operator !== "and")) {
		return [canonical(node)];
	}
	const flat: string[] = [];
	const collect = (entry: Node): void => {
		if (entry.kind === "logical" && entry.operator === node.operator) {
			for (const item of entry.items) collect(item);
		} else {
			flat.push(canonical(entry));
		}
	};
	for (const item of node.items) collect(item);
	return [...new Set(flat)].sort();
};

const fallbackTerm = (source: string): string =>
	`text:${source
		.toLowerCase()
		.replaceAll(/::[a-z_ ]+(?:\(\d+(?:,\d+)?\))?(?:\[\])?/g, "")
		.replaceAll(/[\s"`()]/g, "")}`;

/** The AND-ed conditions of a partial index predicate, in one spelling for the catalog's text and the generator's; empty when there is none. */
export const predicateTerms = (
	dialect: Dialect,
	source: string | null | undefined,
	catalog: boolean,
): string[] => {
	if (source == null || source.trim() === "") return [];
	// information_schema backslash-escapes the MySQL expression text once more, quotes included.
	const text =
		catalog && dialect === "mysql"
			? source.replaceAll(/\\(.)/gs, "$1")
			: source;
	try {
		return terms(parse(text), false);
	} catch {
		return [fallbackTerm(text)];
	}
};

export const samePredicate = (
	live: readonly string[],
	expected: readonly string[],
): boolean =>
	live.length === expected.length &&
	live.every((term, position) => term === expected[position]);

/** True when the expected predicate keeps every live condition, so it covers a subset of the rows the live one covers. */
export const narrowsPredicate = (
	live: readonly string[],
	expected: readonly string[],
): boolean => live.every((term) => expected.includes(term));
