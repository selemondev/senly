/**
 * The editor's headless half: what the completion popup can offer, which
 * statement `Mod+Shift+Enter` runs, and the promise that no SQL token
 * carries a colour of its own.
 *
 * There is no DOM test harness in this repo, so nothing here builds an
 * `EditorView`. An `EditorState` with the Postgres grammar is enough to
 * parse, and `CompletionContext` is enough to ask a completion source what
 * it would say — which is the behaviour a reader actually observes.
 */
import { readFileSync } from "node:fs";

import { CompletionContext } from "@codemirror/autocomplete";
import type { CompletionSource } from "@codemirror/autocomplete";
import { PostgreSQL, schemaCompletionSource } from "@codemirror/lang-sql";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

import type {
	SchemaSnapshot,
	TableMeta,
} from "../../src/lanes/database/contract";
import {
	columnsBySource,
	defaultSchemaOf,
	inScopeColumnSource,
	runTarget,
	SQL_TAG_STYLES,
	sqlLanguage,
	sqlNamespace,
	statementAt,
} from "../src/routes/database/console/editor-language";

const column = (name: string, dataType: string) => ({
	name,
	dataType,
	nullable: false,
	isPrimaryKey: name === "id",
	isUnique: false,
	hasDefault: false,
	defaultExpression: null,
	isGenerated: false,
	enumValues: null,
	maxLength: null,
	ordinal: 0,
});

const table = (
	schema: string,
	name: string,
	columns: { name: string; dataType: string }[],
): TableMeta => ({
	schema,
	name,
	columns: columns.map((each) => column(each.name, each.dataType)),
	primaryKey: ["id"],
	foreignKeys: [],
	indexes: [],
	approximateRowCount: null,
	senlyOwned: false,
});

const SNAPSHOT: SchemaSnapshot = {
	dialect: "postgres",
	// Any 32 hex chars: the hash's value is opaque to the editor, which
	// never reads it — the field only has to satisfy the snapshot type.
	schemaHash: "0123456789abcdef0123456789abcdef",
	capturedAt: "2026-09-12T00:00:00.000Z",
	readOnly: false,
	tables: [
		table("public", "customers", [
			{ name: "id", dataType: "uuid" },
			{ name: "email", dataType: "text" },
		]),
		table("public", "orders", [
			{ name: "id", dataType: "uuid" },
			{ name: "total", dataType: "numeric" },
		]),
		table("audit", "logs", [{ name: "at", dataType: "timestamptz" }]),
	],
};

const stateFor = (doc: string): EditorState =>
	EditorState.create({ doc, extensions: [sqlLanguage] });

/** What a source would put in the popup at `pos`, labels only. */
const offered = (
	source: CompletionSource,
	doc: string,
	pos: number,
): string[] => {
	const result = source(new CompletionContext(stateFor(doc), pos, true));
	if (result === null || result instanceof Promise) return [];
	return result.options.map((option) => option.label);
};

describe("statementAt", () => {
	it("picks the statement the cursor is inside", () => {
		const doc = "select 1;\nselect 2;\nselect 3;";
		expect(statementAt(stateFor(doc), doc.indexOf("select 2") + 3)).toEqual({
			sql: "select 2;",
			from: 10,
			to: 19,
		});
	});

	it("is not fooled by a semicolon inside a string or a dollar-quoted body", () => {
		// The case a regex splitter gets wrong, and the reason this reads the
		// grammar's own parse tree instead of scanning characters.
		expect(statementAt(stateFor("select 'a;b' as x;\nselect 2;"), 5)?.sql).toBe(
			"select 'a;b' as x;",
		);
		expect(
			statementAt(stateFor("select $$one;two$$;\nselect 2;"), 5)?.sql,
		).toBe("select $$one;two$$;");
	});

	it("falls back to the preceding statement when the cursor sits in a comment", () => {
		const doc = "select 1;\n-- a note\nselect 2;";
		expect(statementAt(stateFor(doc), doc.indexOf("note"))?.sql).toBe(
			"select 1;",
		);
	});

	it("has nothing to offer for a document with no statement", () => {
		expect(statementAt(stateFor("   "), 1)).toBeNull();
	});
});

describe("runTarget", () => {
	it("runs the selection when there is one and the whole document when there is not", () => {
		const doc = "select 1;\nselect 2;";
		const whole = EditorState.create({ doc, extensions: [sqlLanguage] });
		expect(runTarget(whole)).toBe("select 1;\nselect 2;");

		const selected = EditorState.create({
			doc,
			selection: { anchor: 10, head: 19 },
			extensions: [sqlLanguage],
		});
		expect(runTarget(selected)).toBe("select 2;");
	});
});

describe("sql completion", () => {
	const schemaSource = schemaCompletionSource({
		dialect: PostgreSQL,
		schema: sqlNamespace(SNAPSHOT),
		defaultSchema: defaultSchemaOf(SNAPSHOT),
	});
	const scopeSource = inScopeColumnSource(
		columnsBySource(SNAPSHOT),
		defaultSchemaOf(SNAPSHOT),
	);

	it("offers the snapshot's schemas and the default schema's tables after FROM", () => {
		const doc = "select * from ";
		expect(offered(schemaSource, doc, doc.length)).toEqual([
			"public",
			"audit",
			"customers",
			"orders",
		]);
	});

	it("offers a table's columns behind its alias", () => {
		const doc = "select c. from customers c";
		expect(offered(schemaSource, doc, doc.indexOf(".") + 1)).toEqual([
			"id",
			"email",
		]);
		const qualified = "select o. from public.orders as o";
		expect(
			offered(schemaSource, qualified, qualified.indexOf(".") + 1),
		).toEqual(["id", "total"]);
	});

	it("offers the statement's in-scope columns where a bare name is legal", () => {
		const where = "select * from customers where ";
		expect(offered(scopeSource, where, where.length)).toEqual(["id", "email"]);

		// Both sides of a join, deduplicated by label.
		const joined =
			"select  from public.orders as o join customers c on c.id = o.id";
		expect(offered(scopeSource, joined, 7)).toEqual(["id", "total", "email"]);
	});

	it("reads every table of a comma-separated FROM, not just the first", () => {
		const commas = "select * from customers, orders where ";
		expect(offered(scopeSource, commas, commas.length)).toEqual([
			"id",
			"email",
			"total",
		]);

		// Aliases sit between a table and the comma that follows it.
		const aliased = "select * from customers c, public.orders as o where ";
		expect(offered(scopeSource, aliased, aliased.length)).toEqual([
			"id",
			"email",
			"total",
		]);
	});

	it("resolves a quoted table name without folding its case", () => {
		const quoted = 'select * from "customers" where ';
		expect(offered(scopeSource, quoted, quoted.length)).toEqual([
			"id",
			"email",
		]);

		// Postgres folds an unquoted name to lower case and leaves a quoted
		// one alone, so `"Customers"` is a different table — and not one the
		// snapshot has.
		const cased = 'select * from "Customers" where ';
		expect(offered(scopeSource, cased, cased.length)).toEqual([]);

		const qualified = 'select * from public."customers" where ';
		expect(offered(scopeSource, qualified, qualified.length)).toEqual([
			"id",
			"email",
		]);
	});

	it("says nothing inside a string literal or a comment", () => {
		const inString = "select * from customers where note = 'cus";
		expect(offered(scopeSource, inString, inString.length)).toEqual([]);

		const inLineComment = "select * from customers where 1 -- todo: fix cus";
		expect(offered(scopeSource, inLineComment, inLineComment.length)).toEqual(
			[],
		);

		const inBlockComment = "select * from customers where 1 /* fix cus";
		expect(offered(scopeSource, inBlockComment, inBlockComment.length)).toEqual(
			[],
		);
	});

	it("keeps the in-scope source out of the positions the schema source owns", () => {
		const afterDot = "select c. from customers c";
		expect(offered(scopeSource, afterDot, afterDot.indexOf(".") + 1)).toEqual(
			[],
		);
		const afterFrom = "select * from ";
		expect(offered(scopeSource, afterFrom, afterFrom.length)).toEqual([]);
	});
});

describe("SQL_TAG_STYLES", () => {
	it("paints every token through the shared code palette, never a colour of its own", () => {
		// The only guard available without a DOM, and the one that matters:
		// a literal hex here would be a second colour vocabulary that the
		// theme attribute cannot reach.
		const editorCss = readFileSync(
			new URL("../src/routes/database/console/editor.css", import.meta.url),
			"utf8",
		);
		const paletteCss = readFileSync(
			new URL("../src/components/code-palette.css", import.meta.url),
			"utf8",
		);
		const declared = paletteCss.match(/--senly-code-[a-z-]+(?=:)/g) ?? [];

		for (const style of SQL_TAG_STYLES) {
			expect(Object.keys(style).sort()).toEqual(["class", "tag"]);
			const rule = new RegExp(
				`\\.${String(style.class)}\\s*\\{([^}]*)\\}`,
			).exec(editorCss);
			expect(rule, `${String(style.class)} is unstyled`).not.toBeNull();
			const used = (rule?.[1] ?? "").match(/--senly-code-[a-z-]+/g) ?? [];
			expect(used.length).toBeGreaterThan(0);
			for (const name of used) expect(declared).toContain(name);
		}
	});
});
