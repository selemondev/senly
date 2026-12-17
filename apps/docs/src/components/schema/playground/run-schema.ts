import { parser } from "@lezer/javascript";
import * as schemaRoot from "@senly/schema";
import * as schemaEngine from "@senly/schema/engine";
import type { LiveSchema, SchemaPlugin } from "@senly/schema/engine";
import { transform } from "sucrase";
import { z } from "zod";

import type { EngineResponse } from "./protocol";
import starterLive from "./starter-live.json";

// SAFETY: the JSON is `introspect`'s output written verbatim by the parity test, which also checks it.
const STARTER_LIVE = starterLive as LiveSchema;

type EngineError = Extract<EngineResponse, { ok: false }>["error"];

const requireModule = (specifier: string) => {
	switch (specifier) {
		case "@senlys/schema":
		case "@senly/schema":
			return schemaRoot;
		case "@senlys/schema/engine":
		case "@senly/schema/engine":
			return schemaEngine;
		default:
			throw new Error(
				`Cannot import "${specifier}". The playground provides "@senlys/schema" and "@senlys/schema/engine".`,
			);
	}
};

const kindObjectSchema = z.object({
	kind: z.enum(["schema", "table"]),
});

const hasKind = (value: unknown, kind: "schema" | "table"): boolean => {
	const parsed = kindObjectSchema.safeParse(value);
	return parsed.success && parsed.data.kind === kind;
};

const isSchema = (value: unknown): value is schemaEngine.SchemaIR =>
	hasKind(value, "schema");

const isTable = (value: unknown): value is schemaEngine.TableBuilder =>
	hasKind(value, "table");

const schemaPluginSchema = z.union([
	z.object({
		name: z.string(),
		tables: z.instanceof(Function),
	}),
	z.object({
		name: z.string(),
		extend: z.instanceof(Function),
	}),
]);

const isPlugin = (value: unknown): value is SchemaPlugin =>
	schemaPluginSchema.safeParse(value).success;

interface SandboxModule {
	exports: object;
}

const schemaFromExports = (module: SandboxModule): schemaEngine.SchemaInput => {
	const entries = Object.entries(module.exports);
	const defaultEntry = entries.find(([key]) => key === "default");
	if (defaultEntry && isSchema(defaultEntry[1])) return defaultEntry[1];
	const named = entries
		.filter(([key]) => key !== "default")
		.map(([, value]) => value);
	const schemas = named.filter(isSchema);
	if (schemas.length === 1) return schemas[0]!;
	const tables: Record<string, schemaEngine.TableBuilder> = {};
	for (const [key, value] of entries) {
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

interface Compiled {
	code: string;
	body: string;
	shifted: ReadonlySet<number>;
}

const FUNCTION_PARAMS = ["require", "module", "exports"] as const;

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
const EVAL_FRAME = /(?:<anonymous>|> Function|Function):(\d+):(\d+)/;
const JSC_EVAL_FRAME = /at anonymous \(.*:(\d+):\d+\)$/;

const evalFrame = (
	stack: string,
): { line: number; column?: number } | undefined => {
	for (const frame of stack.split("\n")) {
		const v8 = EVAL_FRAME.exec(frame);
		if (v8) return { line: Number(v8[1]), column: Number(v8[2]) };
		const jsc = JSC_EVAL_FRAME.exec(frame);
		if (jsc) return { line: Number(jsc[1]) };
	}
	return undefined;
};

let functionHeaderLines: number | undefined;

const headerLines = (): number => {
	if (functionHeaderLines === undefined) {
		try {
			new Function("throw new Error();")();
		} catch (error) {
			const line = evalFrame(
				error instanceof Error ? (error.stack ?? "") : "",
			)?.line;
			functionHeaderLines = line === undefined ? 0 : line - 1;
		}
	}
	return functionHeaderLines ?? 0;
};

const sourcePosition = (
	source: string,
	compiled: Compiled,
	line: number,
	column: number | undefined,
): Pick<EngineError, "line" | "column"> => {
	const sourceLine = source.split("\n")[line - 1];
	if (sourceLine === undefined) return {};
	const codeLine = compiled.code.split("\n")[line - 1] ?? "";
	return column !== undefined &&
		!compiled.shifted.has(line) &&
		sourceLine.slice(0, column) === codeLine.slice(0, column)
		? { line, column }
		: { line };
};

const evalPosition = (
	error: Error,
	source: string,
	compiled: Compiled,
): Pick<EngineError, "line" | "column"> => {
	if (error.stack === undefined) return {};
	const frame = evalFrame(error.stack);
	if (!frame) return {};
	return sourcePosition(
		source,
		compiled,
		frame.line - headerLines(),
		frame.column,
	);
};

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

const BUILDER_ISSUE = /^[a-z]+(?:_[a-z]+)+(?::|$| )/;

const errorWithLocSchema = z.object({
	loc: z.object({
		line: z.coerce.number(),
		column: z.coerce.number(),
	}),
});

// STRUCTURAL: formats any thrown value from evaluating user playground code into an EngineError.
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
	const builderIssue =
		error instanceof Error &&
		error.name === "Error" &&
		BUILDER_ISSUE.test(message);
	const result: EngineError = {
		kind: builderIssue ? "schema" : "runtime",
		message,
	};
	if (error instanceof Error) {
		Object.assign(result, evalPosition(error, source, compiled));
	}
	return result;
};

export const runSchema = (source: string, id = 0): EngineResponse => {
	const started = performance.now();
	let compiled: Compiled;
	try {
		compiled = compile(transform(source, { transforms: ["typescript"] }).code);
	} catch (error) {
		const parsedLoc =
			error instanceof Error ? errorWithLocSchema.safeParse(error) : undefined;
		const loc = parsedLoc?.success ? parsedLoc.data.loc : {};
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
		const module: SandboxModule = { exports: {} };
		run(requireModule, module, module.exports);
		const schema = schemaFromExports(module);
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
