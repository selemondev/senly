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
		.filter(([key]) => key !== "default" && key !== "__esModule")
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

/** The user code position an error was thrown from; the column only when the transform left that line unchanged. */
const evalPosition = (
	error: unknown,
	source: string,
	code: string,
): Pick<EngineError, "line" | "column"> => {
	if (!(error instanceof Error) || typeof error.stack !== "string") return {};
	const frame = error.stack.split("\n").find((line) => EVAL_FRAME.test(line));
	const match = frame === undefined ? null : EVAL_FRAME.exec(frame);
	if (!match) return {};
	const line = Number(match[1]) - headerLines();
	const sourceLine = source.split("\n")[line - 1];
	if (sourceLine === undefined) return {};
	return sourceLine === code.split("\n")[line - 1]
		? { line, column: Number(match[2]) }
		: { line };
};

const positionAt = (source: string, offset: number) => {
	const before = source.slice(0, offset).split("\n");
	return { line: before.length, column: before.at(-1)!.length + 1 };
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
	code: string,
): EngineError => {
	if (error instanceof schemaEngine.SchemaError) {
		const position = issuePosition(source, error.issues);
		return {
			kind: "schema",
			message: error.message,
			...(Object.keys(position).length > 0
				? position
				: evalPosition(error, source, code)),
		};
	}
	const message = error instanceof Error ? error.message : String(error);
	return {
		kind: BUILDER_ISSUE.test(message) ? "schema" : "runtime",
		message,
		...evalPosition(error, source, code),
	};
};

/** Compiles one schema file the way the browser playground does and renders both dialects plus the starter diff. */
export const runSchema = (source: string, id = 0): EngineResponse => {
	const started = performance.now();
	let code: string;
	try {
		code = transform(source, {
			transforms: ["typescript", "imports"],
		}).code;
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

	try {
		const module: { exports: Record<string, unknown> } = { exports: {} };
		new Function("require", "module", "exports", code)(
			requireModule,
			module,
			module.exports,
		);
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
		return { id, ok: false, error: describeFailure(error, source, code) };
	}
};
