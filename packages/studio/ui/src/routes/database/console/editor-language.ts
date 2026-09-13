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
import type { SyntaxNode, Tree } from "@lezer/common";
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

/** A complete parse, or the best incremental one for a very large draft. */
const parseTree = (state: EditorState): Tree =>
	ensureSyntaxTree(state, state.doc.length, 2_000) ?? syntaxTree(state);

const statementNodeAt = (tree: Tree, pos: number): SyntaxNode | null => {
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
	const node = statementNodeAt(parseTree(state), pos);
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

/**
 * One name as the server would store it. Postgres folds an unquoted
 * identifier to lower case and takes a quoted one literally, so `orders`
 * and `"orders"` are the same table while `orders` and `"Orders"` are not;
 * lower-casing both would invent a match the server would refuse. An inner
 * `""` is one escaped quote.
 *
 * Returns null for anything that is not a name — the `.` inside a
 * `CompositeIdentifier`, an operator, a stray comma.
 */
const identifierText = (
	state: EditorState,
	node: SyntaxNode,
): string | null => {
	const raw = state.doc.sliceString(node.from, node.to);
	if (node.name === "Identifier") return raw.toLowerCase();
	if (node.name !== "QuotedIdentifier") return null;
	return raw.slice(1, raw.endsWith('"') ? -1 : undefined).replaceAll('""', '"');
};

/** A `schema.table` key for `columnsBySource`, or null if this is neither. */
const tableKey = (
	state: EditorState,
	node: SyntaxNode,
	defaultSchema: string,
): string | null => {
	if (node.name !== "CompositeIdentifier") {
		const name = identifierText(state, node);
		return name === null ? null : `${defaultSchema}.${name}`;
	}
	const parts: string[] = [];
	for (let part = node.firstChild; part !== null; part = part.nextSibling) {
		const name = identifierText(state, part);
		if (name !== null) parts.push(name);
	}
	return parts.length === 2 ? `${parts[0]}.${parts[1]}` : null;
};

/**
 * Every table the statement's source clauses name. A source clause is a
 * list — `from customers c, public.orders as o` is two tables, and the
 * alias and the `as` sit between a table and the comma that extends the
 * list — so a comma re-arms the search and any other keyword ends it.
 */
const tableRefsIn = (
	state: EditorState,
	statement: SyntaxNode,
	defaultSchema: string,
): string[] => {
	const refs: string[] = [];
	let expecting = false;
	let inSourceList = false;
	for (
		let child = statement.firstChild;
		child !== null;
		child = child.nextSibling
	) {
		if (child.name === "Keyword") {
			const keyword = state.doc.sliceString(child.from, child.to).toLowerCase();
			if (SOURCE_KEYWORDS.includes(keyword)) {
				expecting = true;
				inSourceList = true;
			} else if (keyword !== "as") {
				expecting = false;
				inSourceList = false;
			}
			continue;
		}
		if (
			inSourceList &&
			child.name === "Punctuation" &&
			state.doc.sliceString(child.from, child.to) === ","
		) {
			expecting = true;
			continue;
		}
		if (!expecting) continue;
		expecting = false;
		const key = tableKey(state, child, defaultSchema);
		if (key !== null) refs.push(key);
	}
	return refs;
};

/** Nodes whose text is prose or data, where no column name is a completion. */
const OPAQUE_NODES = ["String", "LineComment", "BlockComment"];

/**
 * Unqualified column completion, which `schemaCompletionSource` does not do:
 * it only descends behind a qualifier. This one reads the statement under
 * the cursor, resolves the tables its FROM/JOIN clauses name, and offers
 * their columns wherever a bare column name is legal — which is most of a
 * SELECT list and all of a WHERE clause.
 *
 * It stays silent in the three places a column name is not what the reader
 * is typing: right after a dot (a qualified lookup, which the schema source
 * owns), right after FROM or JOIN (that position wants tables), and inside
 * a string or a comment, where the text is data or prose and the parse tree
 * says so. Duplicate labels collapse to the first table that offered them;
 * `detail` still names that table, which is the honest answer for a name
 * that is ambiguous in SQL as well.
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

		const tree = parseTree(context.state);
		if (OPAQUE_NODES.includes(tree.resolveInner(context.pos, -1).name)) {
			return null;
		}

		const statement = statementNodeAt(tree, context.pos);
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
