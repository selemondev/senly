/** The SQL editor's DOM-free parts, split out so they can be tested without an `EditorView`. */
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
 * Class names, not colours, so `editor.css` themes them through the `--senly-code-*` variables.
 * Plain `tags.name` stays uncoloured so identifiers read as plain text.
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

/** Prefers `public`, the default `search_path` schema, else the snapshot's first schema. */
export const defaultSchemaOf = (snapshot: SchemaSnapshot): string => {
	let first: string | null = null;
	for (const table of snapshot.tables) {
		if (table.schema === "public") return "public";
		if (first === null) first = table.schema;
	}
	return first ?? "public";
};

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

/** The statement under the cursor; a cursor between statements belongs to the one before it. */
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

const SOURCE_KEYWORDS = ["from", "join", "update", "into"];

/**
 * Postgres folds unquoted names to lower case and keeps quoted ones literal, so `"Orders"` is not `orders`.
 * Null for anything that isn't a name.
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

/** A comma continues the source list (`from a, b`); any keyword other than `as` ends it. */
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

const OPAQUE_NODES = ["String", "LineComment", "BlockComment"];

/**
 * Completes bare column names from the statement's source tables, which `schemaCompletionSource` doesn't.
 * Silent after a dot, where the schema source completes, and inside strings or comments.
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
