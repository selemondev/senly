import { parser } from "@lezer/javascript";
import * as schemaRoot from "@senly/schema";
import * as schemaEngine from "@senly/schema/engine";
import type { LiveSchema, SchemaPlugin } from "@senly/schema/engine";
import { transform } from "sucrase";

import type { EngineResponse } from "./protocol";
import starterLive from "./starter-live.json";

// What PostgreSQL reports for STARTER_SOURCE once its generated DDL has run: a real PGlite database read back
// with `introspect`. The parity test regenerates it and fails when it drifts from the starter.
// SAFETY: the JSON is `introspect`'s output written verbatim by the parity test, which also checks it.
const STARTER_LIVE = starterLive as LiveSchema;

type EngineError = Extract<EngineResponse, { ok: false }>["error"];

const requireModule = (specifier: string) => {
	switch (specifier) {
		case "@senly/schema":
			return schemaRoot;
		case "@senly/schema/engine":
			return schemaEngine;
		default:
			throw new Error(
				`Cannot import "${specifier}". The playground provides "@senly/schema" and "@senly/schema/engine".`,
			);
	}
};

const hasKind = (value: unknown, kind: "schema" | "table"): boolean =>
	typeof value === "object" &&
	value !== null &&
	"kind" in value &&
	value.kind === kind;

const isSchema = (value: unknown): value is schemaEngine.SchemaIR =>
	hasKind(value, "schema");

const isTable = (value: unknown): value is schemaEngine.TableBuilder =>
	hasKind(value, "table");

const isPlugin = (value: unknown): value is SchemaPlugin =>
	typeof value === "object" &&
	value !== null &&
	"name" in value &&
	typeof value.name === "string" &&
	(("tables" in value && typeof value.tables === "function") ||
		("extend" in value && typeof value.extend === "function"));

/** The default export, a single exported compiled schema, or the exported tables plus any exported plugins. */
const schemaFromExports = (
	exports: Record<string, unknown>,
): schemaEngine.SchemaInput => {
	if (isSchema(exports.default)) return exports.default;
	const named = Object.entries(exports)
		.filter(([key]) => key !== "default")
		.map(([, value]) => value);
	const schemas = named.filter(isSchema);
	if (schemas.length === 1) return schemas[0]!;
	const tables: Record<string, schemaEngine.TableBuilder> = {};
	for (const [key, value] of Object.entries(exports)) {
		if (key !== "default" && isTable(value)) tables[key] = value;
	}
	if (Object.keys(tables).length === 0) {
		throw new schemaEngine.SchemaError([
			{
				level: "error",
				code: "no_tables",
				message:
					"The file exports no tables. Export each defineTable(...) result.",
			},
		]);
	}
	const plugins = named.filter(isPlugin);
	return plugins.length === 0
		? tables
		: schemaEngine.buildSchema({ tables, plugins });
};

/**
 * The function body a schema file runs as. Sucrase strips only the types and keeps every line, so errors name the
 * identifiers the file uses. `shifted` holds the lines whose columns the module rewrite moved.
 */
interface Compiled {
	code: string;
	body: string;
	shifted: ReadonlySet<number>;
}

const FUNCTION_PARAMS = ["require", "module", "exports"] as const;

/** The parts of a lezer syntax node the rewrite reads. */
interface SyntaxNode {
	name: string;
	from: number;
	to: number;
	firstChild: SyntaxNode | null;
	nextSibling: SyntaxNode | null;
}

const positionAt = (source: string, offset: number) => {
	const before = source.slice(0, offset).split("\n");
	return { line: before.length, column: before.at(-1)!.length + 1 };
};

const IMPORT_CLAUSE =
	/^import\s+(?:([\w$]+)\s*(?:,\s*)?)?(?:\*\s*as\s+([\w$]+)\s*)?(?:\{([^}]*)\}\s*)?from\s*(["'][^"']*["'])/;

/** `import a, { b as c } from "x"` as `const { default: a, b: c } = require("x")`. */
const importAsRequire = (declaration: string): string | undefined => {
	const sideEffect = /^import\s*(["'][^"']*["'])/.exec(declaration);
	if (sideEffect) return `require(${sideEffect[1]});`;
	const clause = IMPORT_CLAUSE.exec(declaration);
	if (!clause) return undefined;
	const [, fallback, namespace, named, specifier] = clause;
	const keys = [
		...(fallback ? [`default: ${fallback}`] : []),
		...(named ?? "")
			.split(",")
			.map((name) => name.trim())
			.filter(Boolean)
			.map((name) => name.replace(/\s+as\s+/, ": ")),
	];
	const bindings = [
		...(namespace ? [`${namespace} = require(${specifier})`] : []),
		...(keys.length > 0
			? [`{ ${keys.join(", ")} } = ${namespace ?? `require(${specifier})`}`]
			: []),
	];
	return bindings.length > 0
		? `const ${bindings.join(", ")};`
		: `require(${specifier});`;
};

/** The names a declaration binds, skipping default values inside destructuring patterns. */
const boundNames = (node: SyntaxNode, text: (node: SyntaxNode) => string) => {
	const names: string[] = [];
	const visit = (parent: SyntaxNode) => {
		let defaultValue = false;
		for (let child = parent.firstChild; child; child = child.nextSibling) {
			if (child.name === "Equals") defaultValue = true;
			else if (child.name === ",") defaultValue = false;
			else if (defaultValue) continue;
			else if (child.name === "VariableDefinition") names.push(text(child));
			else if (
				child.name === "ObjectPattern" ||
				child.name === "ArrayPattern" ||
				child.name === "PatternProperty"
			) {
				visit(child);
			}
		}
	};
	visit(node);
	return names;
};

/** `{ a as b, c }` as `[["a", "b"], ["c", "c"]]`. */
const exportPairs = (group: string): [string, string][] =>
	group
		.slice(1, -1)
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry) => {
			const [local = entry, name = local] = entry.split(/\s+as\s+/);
			return [local, name];
		});

/** Rewrites the import and export syntax `new Function` rejects in place, keeping every line where it was. */
const compile = (code: string): Compiled => {
	const edits: { from: number; to: number; text: string }[] = [];
	const exported: string[] = [];
	const text = (node: SyntaxNode) => code.slice(node.from, node.to);
	const blank = (node: SyntaxNode) =>
		edits.push({
			from: node.from,
			to: node.to,
			text: text(node).replaceAll(/[^\n]/g, " "),
		});
	const replace = (node: SyntaxNode, replacement: string) =>
		edits.push({
			from: node.from,
			to: node.to,
			text: replacement + "\n".repeat(text(node).split("\n").length - 1),
		});
	const exportTo = (name: string, value: string) =>
		`module.exports[${JSON.stringify(name)}] = ${value};`;

	for (
		let node = parser.parse(code).topNode.firstChild;
		node;
		node = node.nextSibling
	) {
		if (node.name === "ImportDeclaration") {
			const replacement = importAsRequire(text(node));
			if (replacement === undefined) {
				throw Object.assign(
					new SyntaxError("This import form is not supported."),
					{ loc: positionAt(code, node.from) },
				);
			}
			replace(node, replacement);
			continue;
		}
		if (node.name !== "ExportDeclaration") continue;
		const keyword = node.firstChild!;
		const next = keyword.nextSibling;
		const from = node.getChild("String");
		const group = node.getChild("ExportGroup");
		if (from) {
			const required = `require(${text(from)})`;
			replace(
				node,
				group
					? exportPairs(text(group))
							.map(([local, name]) => exportTo(name, `${required}.${local}`))
							.join(" ")
					: `Object.assign(module.exports, ${required});`,
			);
		} else if (group) {
			blank(node);
			for (const [local, name] of exportPairs(text(group))) {
				exported.push(exportTo(name, local));
			}
		} else if (next?.name === "default") {
			const declaration = next.nextSibling;
			const name = declaration?.getChild("VariableDefinition");
			if (
				name &&
				(declaration!.name === "FunctionDeclaration" ||
					declaration!.name === "ClassDeclaration")
			) {
				blank(keyword);
				blank(next);
				exported.push(exportTo("default", text(name)));
			} else {
				edits.push({
					from: keyword.from,
					to: next.to,
					text: "module.exports.default =",
				});
			}
		} else if (next) {
			blank(keyword);
			for (const name of next.name === "VariableDeclaration"
				? boundNames(next, text)
				: [text(next.getChild("VariableDefinition")!)]) {
				exported.push(exportTo(name, name));
			}
		}
	}

	let body = "";
	let offset = 0;
	const shifted = new Set<number>();
	for (const edit of edits) {
		body += code.slice(offset, edit.from) + edit.text;
		offset = edit.to;
		if (edit.text.length !== edit.to - edit.from) {
			const first = code.slice(0, edit.from).split("\n").length;
			const last = first + edit.text.split("\n").length - 1;
			for (let line = first; line <= last; line += 1) shifted.add(line);
		}
	}
	body += code.slice(offset);
	if (exported.length > 0) body += `\n${exported.join(" ")}`;
	return { code, body, shifted };
};

const SYNTAX_POSITION = / \(\d+:\d+\)$/;
// V8 names `new Function` code `<anonymous>`; SpiderMonkey and JavaScriptCore name it `Function`.
const EVAL_FRAME = /(?:<anonymous>|> Function|Function):(\d+):(\d+)/;

let functionHeaderLines: number | undefined;

/** `new Function` prepends a header whose length differs between engines, so it is measured once. */
const headerLines = (): number => {
	if (functionHeaderLines === undefined) {
		try {
			new Function("throw new Error();")();
		} catch (error) {
			const stack = error instanceof Error ? error.stack : undefined;
			const line = EVAL_FRAME.exec(stack ?? "")?.[1];
			functionHeaderLines = line === undefined ? 0 : Number(line) - 1;
		}
	}
	return functionHeaderLines ?? 0;
};

/** A body position as a source position; the column only when everything before it on the line is unchanged. */
const sourcePosition = (
	source: string,
	compiled: Compiled,
	line: number,
	column: number,
): Pick<EngineError, "line" | "column"> => {
	const sourceLine = source.split("\n")[line - 1];
	if (sourceLine === undefined) return {};
	const codeLine = compiled.code.split("\n")[line - 1] ?? "";
	return !compiled.shifted.has(line) &&
		sourceLine.slice(0, column) === codeLine.slice(0, column)
		? { line, column }
		: { line };
};

/** The user code position an error was thrown from. */
const evalPosition = (
	error: unknown,
	source: string,
	compiled: Compiled,
): Pick<EngineError, "line" | "column"> => {
	if (!(error instanceof Error) || typeof error.stack !== "string") return {};
	const frame = error.stack.split("\n").find((line) => EVAL_FRAME.test(line));
	const match = frame === undefined ? null : EVAL_FRAME.exec(frame);
	if (!match) return {};
	return sourcePosition(
		source,
		compiled,
		Number(match[1]) - headerLines(),
		Number(match[2]),
	);
};

/**
 * Engines give no position for a SyntaxError from `new Function`, so the first line whose prefix of the body fails
 * the same way is the line; the column is that line's first statement.
 */
const constructionPosition = (
	error: SyntaxError,
	source: string,
	compiled: Compiled,
): Pick<EngineError, "line" | "column"> => {
	const lines = compiled.body.split("\n");
	for (let line = 1; line <= lines.length; line += 1) {
		try {
			new Function(...FUNCTION_PARAMS, lines.slice(0, line).join("\n"));
		} catch (prefixError) {
			if (
				prefixError instanceof SyntaxError &&
				prefixError.message === error.message
			) {
				const indent = /^\s*/.exec(lines[line - 1]!)![0].length;
				return sourcePosition(source, compiled, line, indent + 1);
			}
		}
	}
	return {};
};

const escapeRegExp = (text: string) =>
	text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Points a schema issue at its table's `defineTable` call, or at the column's name inside it. */
const issuePosition = (
	source: string,
	issues: readonly schemaEngine.SchemaIssue[],
): Pick<EngineError, "line" | "column"> => {
	for (const issue of issues) {
		if (!issue.table) continue;
		const table = new RegExp(
			`defineTable\\(\\s*(["'])${escapeRegExp(issue.table)}\\1`,
		).exec(source);
		if (!table) continue;
		if (issue.column) {
			const next = source.indexOf("defineTable(", table.index + 1);
			const block = source.slice(
				table.index,
				next === -1 ? source.length : next,
			);
			const column = new RegExp(`(["'])${escapeRegExp(issue.column)}\\1`).exec(
				block.slice(table[0].length),
			);
			if (column) {
				return positionAt(source, table.index + table[0].length + column.index);
			}
		}
		return positionAt(source, table.index);
	}
	return {};
};

// Builder checks throw plain errors whose message starts with the issue code, e.g. `invalid_enum_values: ...`.
const BUILDER_ISSUE = /^[a-z]+(?:_[a-z]+)+(?::|$| )/;

const describeFailure = (
	error: unknown,
	source: string,
	compiled: Compiled,
): EngineError => {
	if (error instanceof schemaEngine.SchemaError) {
		const position = issuePosition(source, error.issues);
		return {
			kind: "schema",
			message: error.message,
			...(Object.keys(position).length > 0
				? position
				: evalPosition(error, source, compiled)),
		};
	}
	const message = error instanceof Error ? error.message : String(error);
	// Native errors such as `customer_id is not defined` can start with a snake_case word too.
	const builderIssue =
		error instanceof Error &&
		error.name === "Error" &&
		BUILDER_ISSUE.test(message);
	return {
		kind: builderIssue ? "schema" : "runtime",
		message,
		...evalPosition(error, source, compiled),
	};
};

/** Compiles one schema file the way the browser playground does and renders both dialects plus the starter diff. */
export const runSchema = (source: string, id = 0): EngineResponse => {
	const started = performance.now();
	let compiled: Compiled;
	try {
		compiled = compile(transform(source, { transforms: ["typescript"] }).code);
	} catch (error) {
		// Sucrase's `loc` is 1-based for both the line and the column.
		const loc =
			error instanceof Error &&
			"loc" in error &&
			typeof error.loc === "object" &&
			error.loc !== null &&
			"line" in error.loc &&
			"column" in error.loc
				? { line: Number(error.loc.line), column: Number(error.loc.column) }
				: {};
		return {
			id,
			ok: false,
			error: {
				kind: "syntax",
				message: (error instanceof Error
					? error.message
					: String(error)
				).replace(SYNTAX_POSITION, ""),
				...loc,
			},
		};
	}

	let run: (...args: unknown[]) => void;
	try {
		// SAFETY: `new Function` builds a plain function whose parameters are FUNCTION_PARAMS.
		run = new Function(...FUNCTION_PARAMS, compiled.body) as typeof run;
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return {
			id,
			ok: false,
			error: {
				kind: "syntax",
				message: error.message,
				...constructionPosition(error, source, compiled),
			},
		};
	}

	try {
		const module: { exports: Record<string, unknown> } = { exports: {} };
		run(requireModule, module, module.exports);
		const schema = schemaFromExports(module.exports);
		const render = (dialect: "postgres" | "mysql") =>
			schemaEngine.generateSQL({ dialect, schema }).sql.join("\n\n");
		const plan = schemaEngine.diffSchema({
			schema,
			live: STARTER_LIVE,
			dialect: "postgres",
		});
		return {
			id,
			ok: true,
			postgres: render("postgres"),
			mysql: render("mysql"),
			migration: {
				statements: plan.statements,
				refusals: plan.refusals,
				upToDate: plan.upToDate,
			},
			ms: Math.round(performance.now() - started),
		};
	} catch (error) {
		return { id, ok: false, error: describeFailure(error, source, compiled) };
	}
};
