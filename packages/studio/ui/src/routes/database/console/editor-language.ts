/**
 * Everything the SQL editor does that does not need a DOM.
 *
 * It is a separate module because this repo has no DOM test harness: an
 * `EditorView` cannot be built under vitest, but an `EditorState`, the Lezer
 * parse tree and a `CompletionContext` all can — so the completion sources,
 * the statement lookup and the token-to-class map are provable in a plain
 * node test, and `editor.tsx` is left holding only the wiring.
 *
 * Note what is absent: alias extraction. `schemaCompletionSource` already
 * walks the parse tree for `FROM x AS y`, so data-peek's regex
 * (`apps/desktop/src/renderer/src/components/sql-editor.tsx:203-235`) has
 * no counterpart here — the grammar does that job, and does it through
 * quoting and comments that a regex cannot see.
 */
import type { Completion, CompletionSource } from "@codemirror/autocomplete";
import { PostgreSQL } from "@codemirror/lang-sql";
import type { SQLNamespace } from "@codemirror/lang-sql";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { TagStyle } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { tags } from "@lezer/highlight";

import type { SchemaSnapshot } from "../../../../../src/lanes/database/contract";

/** The grammar alone, so a test can parse without an `EditorView`. */
export const sqlLanguage = PostgreSQL.language;

/**
 * Class names, never colours: `syntaxHighlighting` emits these verbatim and
 * `editor.css` gives them the same `--senly-code-*` variables the JSON
 * viewer uses. That is what makes a theme switch a pure cascade event.
 *
 * The tags are the ones `@codemirror/lang-sql` actually assigns (its
 * `styleTags` block): `Builtin` is `standard(name)`, `QuotedIdentifier` is
 * `special(string)`, `SpecialVar` is `special(name)`. That last mapping is
 * dormant under Postgres — the dialect declares `specialVar: ""`, so `$1`
 * lexes as a bare `$` and a number rather than one placeholder token — and
 * it is kept because the class is what the dialect's own choice decides,
 * not this module's.
 * Plain `tags.name` is deliberately absent: an identifier is the text, and
 * colouring it too would leave nothing unpainted to read against.
 */
export const SQL_TAG_STYLES: readonly TagStyle[] = [
	{ tag: tags.keyword, class: "senly-code__keyword" },
	{ tag: tags.typeName, class: "senly-code__type" },
	{ tag: tags.standard(tags.name), class: "senly-code__function" },
	{
		tag: [tags.string, tags.special(tags.string)],
		class: "senly-code__string",
	},
	{ tag: tags.number, class: "senly-code__number" },
	{ tag: [tags.bool, tags.null], class: "senly-code__literal" },
	{
		tag: [tags.lineComment, tags.blockComment],
		class: "senly-code__comment",
	},
	{ tag: tags.special(tags.name), class: "senly-code__key" },
	{
		tag: [
			tags.operator,
			tags.punctuation,
			tags.paren,
			tags.brace,
			tags.squareBracket,
		],
		class: "senly-code__punctuation",
	},
];

/**
 * Which schema an unqualified table name means. `public` when the snapshot
 * has it, because that is what an unqualified name resolves to in a default
 * `search_path`; otherwise the first schema the snapshot carries, so a
 * single-schema app still completes bare names.
 */
export const defaultSchemaOf = (snapshot: SchemaSnapshot): string => {
	let first: string | null = null;
	for (const table of snapshot.tables) {
		if (table.schema === "public") return "public";
		if (first === null) first = table.schema;
	}
	return first ?? "public";
};

/**
 * The snapshot as `schemaCompletionSource` wants it: schema → table →
 * columns. `detail` is the column's physical type, so the popup answers
 * "what is this column" without a second lookup.
 */
export const sqlNamespace = (snapshot: SchemaSnapshot): SQLNamespace => {
	const namespace: Record<string, Record<string, Completion[]>> = {};
	for (const table of snapshot.tables) {
		const tables = namespace[table.schema] ?? {};
		namespace[table.schema] = tables;
		tables[table.name] = table.columns.map((column) => ({
			label: column.name,
			type: "property",
			detail: column.dataType,
		}));
	}
	return namespace;
};

export type ColumnsBySource = Record<string, Completion[]>;

/** The same columns, keyed `schema.table`, for the in-scope source below. */
export const columnsBySource = (snapshot: SchemaSnapshot): ColumnsBySource => {
	const columns: ColumnsBySource = {};
	for (const table of snapshot.tables) {
		columns[`${table.schema}.${table.name}`] = table.columns.map((column) => ({
			label: column.name,
			type: "property",
			detail: `${table.name}.${column.name}`,
		}));
	}
	return columns;
};

export type StatementSpan = { sql: string; from: number; to: number };

const statementNodeAt = (
	state: EditorState,
	pos: number,
): SyntaxNode | null => {
	// A complete parse, or the best incremental one for a very large draft.
	const tree =
		ensureSyntaxTree(state, state.doc.length, 2_000) ?? syntaxTree(state);
	let first: SyntaxNode | null = null;
	let preceding: SyntaxNode | null = null;
	for (const node of tree.topNode.getChildren("Statement")) {
		if (first === null) first = node;
		if (node.from <= pos && pos <= node.to) return node;
		if (node.to <= pos) preceding = node;
	}
	return preceding ?? first;
};

/**
 * The statement the cursor is in. A cursor in the whitespace or comment
 * between two statements belongs to the one before it — that is where the
 * reader just finished typing. A cursor before the first statement gets the
 * first, because there is nothing behind it to mean.
 */
export const statementAt = (
	state: EditorState,
	pos: number,
): StatementSpan | null => {
	const node = statementNodeAt(state, pos);
	if (node === null) return null;
	const sql = state.doc.sliceString(node.from, node.to).trim();
	return sql === "" ? null : { sql, from: node.from, to: node.to };
};

/** What `Mod+Enter` runs: the selection when there is one, else everything. */
export const runTarget = (state: EditorState): string => {
	const range = state.selection.main;
	return range.empty
		? state.doc.toString().trim()
		: state.doc.sliceString(range.from, range.to).trim();
};

/** The clauses that introduce a table into a statement's scope. */
const SOURCE_KEYWORDS = ["from", "join", "update", "into"];

const tableRefsIn = (
	state: EditorState,
	statement: SyntaxNode,
	defaultSchema: string,
): string[] => {
	const refs: string[] = [];
	let expecting = false;
	for (
		let child = statement.firstChild;
		child !== null;
		child = child.nextSibling
	) {
		const text = state.doc.sliceString(child.from, child.to).toLowerCase();
		if (child.name === "Keyword") {
			expecting = SOURCE_KEYWORDS.includes(text);
			continue;
		}
		if (!expecting) continue;
		expecting = false;
		if (child.name === "Identifier") {
			refs.push(`${defaultSchema}.${text}`);
			continue;
		}
		if (child.name !== "CompositeIdentifier") continue;
		const parts = text.split(".");
		if (parts.length === 2) refs.push(text);
	}
	return refs;
};

/**
 * Unqualified column completion, which `schemaCompletionSource` does not do:
 * it only descends behind a qualifier. This one reads the statement under
 * the cursor, resolves the tables its FROM/JOIN clauses name, and offers
 * their columns wherever a bare column name is legal — which is most of a
 * SELECT list and all of a WHERE clause.
 *
 * It stays silent in the two places the schema source already owns: right
 * after a dot (that is a qualified lookup) and right after FROM or JOIN
 * (that position wants tables, not columns). Duplicate labels collapse to
 * the first table that offered them; `detail` still names that table, which
 * is the honest answer for a name that is ambiguous in SQL as well.
 */
export const inScopeColumnSource =
	(columns: ColumnsBySource, defaultSchema: string): CompletionSource =>
	(context) => {
		const word = context.matchBefore(/[\w$]*/);
		if (word === null) return null;
		if (word.from === word.to && !context.explicit) return null;
		const before = context.state.doc.sliceString(
			Math.max(0, word.from - 1),
			word.from,
		);
		if (before === ".") return null;

		const statement = statementNodeAt(context.state, context.pos);
		if (statement === null) return null;

		const options: Completion[] = [];
		const seen: Record<string, true> = {};
		for (const ref of tableRefsIn(context.state, statement, defaultSchema)) {
			for (const column of columns[ref] ?? []) {
				if (seen[column.label] === true) continue;
				seen[column.label] = true;
				options.push(column);
			}
		}
		if (options.length === 0) return null;
		return { from: word.from, options, validFor: /^[\w$]*$/ };
	};
