import type { StatementKind, WriteKind } from "./contract";
import type { DatabaseDialect } from "./contract";

export type SqlSyntax = {
	nestedBlockComments: boolean;
	dollarQuotes: boolean;
	backslashEscapes: boolean;
	backtickIdentifiers: boolean;
	hashComments: boolean;
	dashCommentNeedsSpace: boolean;
	executableComments: boolean;
	identifierQuote: '"' | "`";
	readKeywords: readonly string[];
	explainWords: readonly string[];
	explainFormatOption: boolean;
	lockInShareMode: boolean;
	optionalInto: boolean;
	insertModifiers: ReadonlySet<string>;
	updateModifiers: ReadonlySet<string>;
	deleteModifiers: ReadonlySet<string>;
};

const NO_MODIFIERS: ReadonlySet<string> = new Set();

const POSTGRES_SYNTAX: SqlSyntax = {
	nestedBlockComments: true,
	dollarQuotes: true,
	backslashEscapes: false,
	backtickIdentifiers: false,
	hashComments: false,
	dashCommentNeedsSpace: false,
	executableComments: false,
	identifierQuote: '"',
	readKeywords: ["SELECT", "TABLE", "VALUES"],
	explainWords: ["ANALYZE", "ANALYSE", "VERBOSE"],
	explainFormatOption: false,
	lockInShareMode: false,
	optionalInto: false,
	insertModifiers: NO_MODIFIERS,
	updateModifiers: NO_MODIFIERS,
	deleteModifiers: NO_MODIFIERS,
};

const MYSQL_SYNTAX: SqlSyntax = {
	nestedBlockComments: false,
	dollarQuotes: false,
	backslashEscapes: true,
	backtickIdentifiers: true,
	hashComments: true,
	dashCommentNeedsSpace: true,
	executableComments: true,
	identifierQuote: "`",
	readKeywords: ["SELECT", "TABLE", "VALUES", "SHOW", "DESCRIBE", "DESC"],
	explainWords: ["ANALYZE", "EXTENDED", "PARTITIONS"],
	explainFormatOption: true,
	lockInShareMode: true,
	optionalInto: true,
	insertModifiers: new Set([
		"LOW_PRIORITY",
		"DELAYED",
		"HIGH_PRIORITY",
		"IGNORE",
	]),
	updateModifiers: new Set(["LOW_PRIORITY", "IGNORE"]),
	deleteModifiers: new Set(["LOW_PRIORITY", "QUICK", "IGNORE"]),
};

export type SplitStatement = {
	sql: string;
	startLine: number;
	endLine: number;
};

export type StatementClass = StatementKind | "write";

export type DmlInfo = { kind: WriteKind; tables: string[] };

const createScanner = (syntax: SqlSyntax) => {
	const isSpace = (char: string): boolean =>
		char === " " ||
		char === "\n" ||
		char === "\r" ||
		char === "\t" ||
		char === "\f" ||
		char === "\v";

	const isWordStart = (char: string): boolean =>
		(char >= "a" && char <= "z") ||
		(char >= "A" && char <= "Z") ||
		char === "_" ||
		char >= "\u0080";

	const isDigit = (char: string): boolean => char >= "0" && char <= "9";

	const isWordChar = (char: string): boolean =>
		isWordStart(char) || isDigit(char);

	const isIdentifierChar = (char: string): boolean =>
		isWordChar(char) || char === "$";

	const skipIdentifier = (sql: string, at: number): number => {
		let i = at + 1;
		while (i < sql.length && isIdentifierChar(sql[i] ?? "")) i++;
		return i;
	};

	const isEscapeString = (sql: string, at: number): boolean => {
		const prefix = sql[at - 1] ?? "";
		if (prefix !== "E" && prefix !== "e") return false;
		const before = sql[at - 2];
		return before === undefined || !isIdentifierChar(before);
	};

	const skipQuoted = (
		sql: string,
		at: number,
		quote: string,
		backslash: boolean,
	): number => {
		let i = at + 1;
		while (i < sql.length) {
			const char = sql[i] ?? "";
			if (backslash && char === "\\") {
				i += 2;
				continue;
			}
			if (char === quote) {
				if (sql[i + 1] === quote) {
					i += 2;
					continue;
				}
				return i + 1;
			}
			i++;
		}
		return sql.length;
	};

	const skipLineComment = (sql: string, at: number): number => {
		let i = at;
		while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") i++;
		return i;
	};

	const skipBlockComment = (
		sql: string,
		at: number,
		nested: boolean,
	): number => {
		let depth = 0;
		let i = at;
		while (i < sql.length) {
			if (sql[i] === "/" && sql[i + 1] === "*" && (nested || depth === 0)) {
				depth++;
				i += 2;
				continue;
			}
			if (sql[i] === "*" && sql[i + 1] === "/") {
				depth--;
				i += 2;
				if (depth === 0) return i;
				continue;
			}
			i++;
		}
		return sql.length;
	};

	const skipDollarQuoted = (sql: string, at: number): number => {
		if (isDigit(sql[at + 1] ?? "")) return -1;
		let i = at + 1;
		while (i < sql.length && isWordChar(sql[i] ?? "")) i++;
		if (sql[i] !== "$") return -1;
		const tag = sql.slice(at, i + 1);
		const close = sql.indexOf(tag, i + 1);
		return close === -1 ? sql.length : close + tag.length;
	};

	const isDashComment = (sql: string, at: number): boolean => {
		if (sql[at] !== "-" || sql[at + 1] !== "-") return false;
		if (!syntax.dashCommentNeedsSpace) return true;
		const after = sql[at + 2];
		return after === undefined || isSpace(after) || after < " ";
	};

	const isCommentStart = (sql: string, at: number): boolean =>
		isDashComment(sql, at) ||
		(sql[at] === "/" && sql[at + 1] === "*") ||
		(syntax.hashComments && sql[at] === "#");

	const skipOpaque = (sql: string, at: number): number => {
		const char = sql[at] ?? "";
		if (isWordChar(char)) return skipIdentifier(sql, at);
		if (char === "'") {
			return skipQuoted(
				sql,
				at,
				"'",
				syntax.backslashEscapes || isEscapeString(sql, at),
			);
		}
		if (char === '"') {
			return skipQuoted(sql, at, '"', syntax.backslashEscapes);
		}
		if (char === "`" && syntax.backtickIdentifiers) {
			return skipQuoted(sql, at, "`", false);
		}
		if (isDashComment(sql, at) || (syntax.hashComments && char === "#")) {
			return skipLineComment(sql, at);
		}
		if (char === "/" && sql[at + 1] === "*") {
			return skipBlockComment(sql, at, syntax.nestedBlockComments);
		}
		if (char === "$" && syntax.dollarQuotes) return skipDollarQuoted(sql, at);
		return -1;
	};

	const splitStatements = (sql: string): SplitStatement[] => {
		const statements: SplitStatement[] = [];
		let line = 1;
		let start = -1;
		let end = -1;
		let startLine = 1;
		let endLine = 1;
		let i = 0;

		const flush = (): void => {
			if (start !== -1 && end > start) {
				statements.push({ sql: sql.slice(start, end), startLine, endLine });
			}
			start = -1;
			end = -1;
		};

		while (i < sql.length) {
			const char = sql[i] ?? "";
			if (char === "\n") {
				line++;
				i++;
				continue;
			}
			if (isSpace(char)) {
				i++;
				continue;
			}
			if (char === ";") {
				flush();
				i++;
				continue;
			}

			const opaque = skipOpaque(sql, i);
			const next = opaque === -1 ? i + 1 : opaque;
			if (start === -1) {
				start = i;
				startLine = line;
			}
			for (let j = i; j < next; j++) {
				if (sql[j] === "\n") line++;
			}
			end = next;
			endLine = line;
			i = next;
		}

		flush();
		return statements;
	};

	type Token = { text: string; start: number; end: number };

	const nextToken = (sql: string, at: number): Token | null => {
		let i = at;
		while (i < sql.length) {
			const char = sql[i] ?? "";
			if (isSpace(char)) {
				i++;
				continue;
			}
			if (isCommentStart(sql, i)) {
				i = skipOpaque(sql, i);
				continue;
			}
			break;
		}
		if (i >= sql.length) return null;

		const char = sql[i] ?? "";
		if (isWordStart(char)) {
			const end = skipIdentifier(sql, i);
			return { text: sql.slice(i, end).toUpperCase(), start: i, end };
		}
		const opaque = skipOpaque(sql, i);
		return { text: char, start: i, end: opaque === -1 ? i + 1 : opaque };
	};

	const skipParens = (sql: string, at: number): number => {
		let depth = 0;
		let i = at;
		while (i < sql.length) {
			const opaque = skipOpaque(sql, i);
			if (opaque !== -1) {
				i = opaque;
				continue;
			}
			const char = sql[i];
			if (char === "(") depth++;
			else if (char === ")") {
				depth--;
				i++;
				if (depth === 0) return i;
				continue;
			}
			i++;
		}
		return sql.length;
	};

	const READ_KEYWORDS = new Set(syntax.readKeywords);

	const EXPLAIN_WORDS = new Set(syntax.explainWords);

	const MAIN_KEYWORDS = new Set([
		"SELECT",
		"TABLE",
		"VALUES",
		"INSERT",
		"UPDATE",
		"DELETE",
		"MERGE",
		"WITH",
	]);

	const LOCKING_WORDS = new Set(["UPDATE", "SHARE", "NO", "KEY"]);

	const skipExplainOption = (sql: string, token: Token): number | null => {
		if (EXPLAIN_WORDS.has(token.text)) return token.end;
		if (syntax.explainFormatOption && token.text === "FORMAT") {
			const equals = nextToken(sql, token.end);
			if (equals === null || equals.text !== "=") return null;
			const format = nextToken(sql, equals.end);
			return format === null ? null : format.end;
		}
		return null;
	};

	const CLASSIFY_MAX_DEPTH = 8;

	const bodyWrites = (sql: string, at: number): boolean => {
		let cursor = at;
		for (;;) {
			const token = nextToken(sql, cursor);
			if (token === null || token.text === ")") return false;
			if (token.text === "(") {
				cursor = skipParens(sql, token.start);
				continue;
			}
			if (token.text === "INTO") return true;
			if (syntax.lockInShareMode && token.text === "LOCK") {
				const mode = nextToken(sql, token.end);
				if (mode !== null && mode.text === "IN") return true;
			}
			if (token.text === "FOR") {
				const strength = nextToken(sql, token.end);
				if (strength !== null && LOCKING_WORDS.has(strength.text)) return true;
			}
			cursor = token.end;
		}
	};

	const classifyFrom = (
		sql: string,
		at: number,
		depth: number,
	): StatementClass => {
		const head = nextToken(sql, at);
		if (head === null) return "empty";
		if (depth > CLASSIFY_MAX_DEPTH) return "write";
		if (READ_KEYWORDS.has(head.text)) {
			return bodyWrites(sql, head.end) ? "write" : "rows";
		}
		if (head.text === "EXPLAIN") return classifyExplain(sql, head.end, depth);
		if (head.text === "WITH") return classifyWith(sql, head.end, depth);
		if (head.text === "(") {
			const inner = classifyFrom(sql, head.start + 1, depth + 1);
			if (inner === "write") return "write";
			return bodyWrites(sql, skipParens(sql, head.start)) ? "write" : inner;
		}
		return "write";
	};

	const classifyExplain = (
		sql: string,
		at: number,
		depth: number,
	): StatementClass => {
		let cursor = at;
		for (;;) {
			const token = nextToken(sql, cursor);
			if (token === null) return "explain";
			if (token.text === "(") {
				cursor = skipParens(sql, token.start);
				continue;
			}
			const skipped = skipExplainOption(sql, token);
			if (skipped !== null) {
				cursor = skipped;
				continue;
			}
			break;
		}
		return classifyFrom(sql, cursor, depth + 1) === "write"
			? "write"
			: "explain";
	};

	const classifyWith = (
		sql: string,
		at: number,
		depth: number,
	): StatementClass => {
		let cursor = at;
		const recursive = nextToken(sql, cursor);
		if (recursive !== null && recursive.text === "RECURSIVE") {
			cursor = recursive.end;
		}

		for (;;) {
			const name = nextToken(sql, cursor);
			if (name === null) return "write";
			cursor = name.end;

			let head = nextToken(sql, cursor);
			if (head === null) return "write";
			if (head.text === "(") {
				cursor = skipParens(sql, head.start);
				head = nextToken(sql, cursor);
				if (head === null) return "write";
			}
			if (head.text !== "AS") return "write";
			cursor = head.end;

			for (;;) {
				const modifier = nextToken(sql, cursor);
				if (modifier === null) return "write";
				if (modifier.text === "NOT" || modifier.text === "MATERIALIZED") {
					cursor = modifier.end;
					continue;
				}
				if (modifier.text !== "(") return "write";
				if (classifyFrom(sql, modifier.start + 1, depth + 1) === "write") {
					return "write";
				}
				cursor = skipParens(sql, modifier.start);
				break;
			}

			let separated = false;
			while (!separated) {
				const token = nextToken(sql, cursor);
				if (token === null) return "write";
				if (token.text === ",") {
					cursor = token.end;
					separated = true;
					continue;
				}
				if (token.text === "(") {
					const group = classifyFrom(sql, token.start, depth + 1);
					if (group !== "write") return group;
					cursor = skipParens(sql, token.start);
					continue;
				}
				if (MAIN_KEYWORDS.has(token.text)) {
					return classifyFrom(sql, token.start, depth + 1);
				}
				cursor = token.end;
			}
		}
	};

	const hidesExecutableComment = (sql: string): boolean =>
		syntax.executableComments && /\/\*M?!/.test(sql);

	const classifyStatement = (sql: string): StatementClass =>
		hidesExecutableComment(sql) ? "write" : classifyFrom(sql, 0, 0);

	const leadingKeyword = (sql: string): string => nextToken(sql, 0)?.text ?? "";

	const identifierOf = (
		sql: string,
		token: Token,
	): { name: string; end: number } | null => {
		if (token.text === syntax.identifierQuote) {
			const inner = sql.slice(token.start + 1, token.end - 1);
			const quote = syntax.identifierQuote;
			return { name: inner.replaceAll(quote + quote, quote), end: token.end };
		}
		if (isWordStart(sql[token.start] ?? "")) {
			return { name: token.text.toLowerCase(), end: token.end };
		}
		return null;
	};

	const targetName = (
		sql: string,
		at: number,
	): { name: string; end: number } | null => {
		const head = nextToken(sql, at);
		if (head === null) return null;
		const first = identifierOf(sql, head);
		if (first === null) return null;
		let name = first.name;
		let cursor = first.end;
		for (;;) {
			const dot = nextToken(sql, cursor);
			if (dot === null || dot.text !== ".") return { name, end: cursor };
			const part = nextToken(sql, dot.end);
			if (part === null) return null;
			const piece = identifierOf(sql, part);
			if (piece === null) return null;
			name = `${name}.${piece.name}`;
			cursor = piece.end;
		}
	};

	const skipModifiers = (
		sql: string,
		at: number,
		modifiers: ReadonlySet<string>,
	): number => {
		let cursor = at;
		for (;;) {
			const token = nextToken(sql, cursor);
			if (token === null || !modifiers.has(token.text)) return cursor;
			cursor = token.end;
		}
	};

	const insertInfo = (sql: string, at: number): DmlInfo | null => {
		const into = nextToken(sql, skipModifiers(sql, at, syntax.insertModifiers));
		if (into === null) return null;
		const optionalInto = syntax.optionalInto && into.text !== "INTO";
		if (into.text !== "INTO" && !optionalInto) return null;
		const target = targetName(sql, optionalInto ? into.start : into.end);
		return target === null ? null : { kind: "insert", tables: [target.name] };
	};

	const updateInfo = (sql: string, at: number): DmlInfo | null => {
		const head = nextToken(sql, skipModifiers(sql, at, syntax.updateModifiers));
		if (head === null) return null;
		const target = targetName(
			sql,
			head.text === "ONLY" ? head.end : head.start,
		);
		return target === null ? null : { kind: "update", tables: [target.name] };
	};

	const deleteInfo = (sql: string, at: number): DmlInfo | null => {
		const from = nextToken(sql, skipModifiers(sql, at, syntax.deleteModifiers));
		if (from === null || from.text !== "FROM") return null;
		const head = nextToken(sql, from.end);
		if (head === null) return null;
		const target = targetName(
			sql,
			head.text === "ONLY" ? head.end : head.start,
		);
		return target === null ? null : { kind: "delete", tables: [target.name] };
	};

	const dmlInfoWith = (sql: string, at: number): DmlInfo | null => {
		let cursor = at;
		const recursive = nextToken(sql, cursor);
		if (recursive !== null && recursive.text === "RECURSIVE") {
			cursor = recursive.end;
		}

		for (;;) {
			const name = nextToken(sql, cursor);
			if (name === null) return null;
			cursor = name.end;

			let head = nextToken(sql, cursor);
			if (head === null) return null;
			if (head.text === "(") {
				cursor = skipParens(sql, head.start);
				head = nextToken(sql, cursor);
				if (head === null) return null;
			}
			if (head.text !== "AS") return null;
			cursor = head.end;

			for (;;) {
				const modifier = nextToken(sql, cursor);
				if (modifier === null) return null;
				if (modifier.text === "NOT" || modifier.text === "MATERIALIZED") {
					cursor = modifier.end;
					continue;
				}
				if (modifier.text !== "(") return null;
				cursor = skipParens(sql, modifier.start);
				break;
			}

			let separated = false;
			while (!separated) {
				const token = nextToken(sql, cursor);
				if (token === null) return null;
				if (token.text === ",") {
					cursor = token.end;
					separated = true;
					continue;
				}
				if (token.text === "(") {
					cursor = skipParens(sql, token.start);
					continue;
				}
				if (token.text === "INSERT") return insertInfo(sql, token.end);
				if (token.text === "UPDATE") return updateInfo(sql, token.end);
				if (token.text === "DELETE") return deleteInfo(sql, token.end);
				if (MAIN_KEYWORDS.has(token.text)) return null;
				cursor = token.end;
			}
		}
	};

	const dmlInfoFrom = (sql: string, at: number): DmlInfo | null => {
		const head = nextToken(sql, at);
		if (head === null) return null;
		if (head.text === "INSERT") return insertInfo(sql, head.end);
		if (head.text === "UPDATE") return updateInfo(sql, head.end);
		if (head.text === "DELETE") return deleteInfo(sql, head.end);
		if (head.text === "WITH") return dmlInfoWith(sql, head.end);
		return null;
	};

	const dmlInfo = (sql: string): DmlInfo | null =>
		hidesExecutableComment(sql) ? null : dmlInfoFrom(sql, 0);

	const explainedKeyword = (sql: string): string => {
		let cursor = nextToken(sql, 0)?.end ?? 0;
		for (;;) {
			const token = nextToken(sql, cursor);
			if (token === null) return "";
			if (token.text === "(") {
				cursor = skipParens(sql, token.start);
				continue;
			}
			const skipped = skipExplainOption(sql, token);
			if (skipped !== null) {
				cursor = skipped;
				continue;
			}
			return token.text;
		}
	};

	return {
		splitStatements,
		classifyStatement,
		leadingKeyword,
		dmlInfo,
		explainedKeyword,
		readKeywords: READ_KEYWORDS,
	};
};

export type SqlScanner = ReturnType<typeof createScanner>;

const SCANNERS: Record<DatabaseDialect, SqlScanner> = {
	postgres: createScanner(POSTGRES_SYNTAX),
	mysql: createScanner(MYSQL_SYNTAX),
};

export const scannerFor = (dialect: DatabaseDialect): SqlScanner =>
	SCANNERS[dialect];
