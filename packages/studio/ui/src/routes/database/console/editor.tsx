import {
	autocompletion,
	closeBrackets,
	closeBracketsKeymap,
	completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
	keywordCompletionSource,
	PostgreSQL,
	schemaCompletionSource,
} from "@codemirror/lang-sql";
import {
	bracketMatching,
	HighlightStyle,
	indentOnInput,
	syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import {
	drawSelection,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
	placeholder,
	rectangularSelection,
} from "@codemirror/view";
import { useEffect, useMemo, useRef } from "react";
import type { ReactElement } from "react";
import { formatDialect, postgresql } from "sql-formatter";

import type { SchemaSnapshot } from "../../../../../src/lanes/database/contract";
import {
	columnsBySource,
	defaultSchemaOf,
	inScopeColumnSource,
	runTarget,
	SQL_TAG_STYLES,
	sqlLanguage,
	sqlNamespace,
	statementAt,
} from "./editor-language";

import "./editor.css";

export type SqlEditorProps = {
	value: string;
	/** Null while the lane's snapshot is in flight; completion degrades to keywords. */
	schema: SchemaSnapshot | null;
	disabled: boolean;
	onChange: (sql: string) => void;
	onRun: (sql: string) => void;
};

/** Token-only chrome; the generated `EditorView.theme` class outranks CodeMirror's defaults. */
const chrome = EditorView.theme({
	"&": {
		height: "100%",
		backgroundColor: "transparent",
		color: "var(--senly-color-foreground)",
		fontSize: "var(--senly-text-base)",
	},
	"&.cm-focused": { outline: "none" },
	".cm-scroller": {
		fontFamily: "var(--senly-font-mono)",
		lineHeight: "1.55",
	},
	".cm-content": {
		padding: "8px 0",
		caretColor: "var(--senly-color-foreground)",
	},
	".cm-gutters": {
		backgroundColor: "transparent",
		borderRight: "1px solid var(--senly-color-border)",
		color: "var(--senly-color-disabled-foreground)",
	},
	".cm-activeLine": { backgroundColor: "var(--senly-color-muted)" },
	".cm-activeLineGutter": {
		backgroundColor: "transparent",
		color: "var(--senly-color-muted-foreground)",
	},
	".cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection":
		{ backgroundColor: "var(--senly-code-selection)" },
	".cm-placeholder": {
		color: "var(--senly-color-disabled-foreground)",
	},
	".cm-tooltip": {
		backgroundColor: "var(--senly-color-popover)",
		color: "var(--senly-color-popover-foreground)",
		border: "1px solid var(--senly-color-border)",
		borderRadius: "var(--senly-radius-control)",
		boxShadow: "var(--senly-shadow-floating)",
	},
	".cm-tooltip-autocomplete > ul > li[aria-selected]": {
		backgroundColor: "var(--senly-color-accent)",
		color: "var(--senly-color-accent-foreground)",
	},
	".cm-completionDetail": {
		color: "var(--senly-color-muted-foreground)",
		fontStyle: "normal",
	},
});

/** `formatDialect`, not `format`: the full bundle carries dialects the connector refuses and is ~4x larger. */
const formatDocument = (view: EditorView): boolean => {
	const current = view.state.doc.toString();
	if (current.trim() === "") return true;
	let formatted = current;
	try {
		formatted = formatDialect(current, {
			dialect: postgresql,
			keywordCase: "upper",
			useTabs: true,
			expressionWidth: 72,
		});
	} catch {
		// A half-typed statement doesn't parse; leave the draft unformatted.
		return true;
	}
	if (formatted === current) return true;
	view.dispatch({
		changes: { from: 0, to: current.length, insert: formatted },
		selection: {
			anchor: Math.min(view.state.selection.main.head, formatted.length),
		},
	});
	return true;
};

export const SqlEditor = ({
	value,
	schema,
	disabled,
	onChange,
	onRun,
}: SqlEditorProps): ReactElement => {
	const host = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView | null>(null);
	const initial = useRef(value);
	const compartments = useRef({
		completion: new Compartment(),
		editable: new Compartment(),
	});
	// The view outlives renders, so its keymap reads handlers through a ref to avoid stale props.
	const handlers = useRef({ onChange, onRun });

	useEffect(() => {
		handlers.current = { onChange, onRun };
	}, [onChange, onRun]);

	const completion = useMemo<Extension>(() => {
		if (schema === null) return [];
		const defaultSchema = defaultSchemaOf(schema);
		return [
			sqlLanguage.data.of({
				autocomplete: schemaCompletionSource({
					dialect: PostgreSQL,
					schema: sqlNamespace(schema),
					defaultSchema,
				}),
			}),
			sqlLanguage.data.of({
				autocomplete: inScopeColumnSource(
					columnsBySource(schema),
					defaultSchema,
				),
			}),
		];
	}, [schema]);

	useEffect(() => {
		const parent = host.current;
		if (parent === null) return;
		const { completion: completionSlot, editable } = compartments.current;
		const instance = new EditorView({
			parent,
			state: EditorState.create({
				doc: initial.current,
				extensions: [
					lineNumbers(),
					highlightActiveLine(),
					highlightActiveLineGutter(),
					drawSelection(),
					rectangularSelection(),
					history(),
					bracketMatching(),
					indentOnInput(),
					closeBrackets(),
					autocompletion(),
					placeholder("SELECT * FROM …"),
					EditorView.lineWrapping,
					sqlLanguage,
					sqlLanguage.data.of({
						autocomplete: keywordCompletionSource(PostgreSQL, true),
					}),
					completionSlot.of([]),
					editable.of([]),
					syntaxHighlighting(HighlightStyle.define(SQL_TAG_STYLES)),
					// Highest, because `defaultKeymap` binds Mod-Enter to `insertBlankLine`.
					// stopPropagation stops the page's own Mod+Enter listener running it twice.
					Prec.highest(
						keymap.of([
							{
								key: "Mod-Enter",
								preventDefault: true,
								stopPropagation: true,
								run: (target) => {
									handlers.current.onRun(runTarget(target.state));
									return true;
								},
							},
							{
								key: "Mod-Shift-Enter",
								preventDefault: true,
								stopPropagation: true,
								run: (target) => {
									const found = statementAt(
										target.state,
										target.state.selection.main.head,
									);
									handlers.current.onRun(
										found === null ? runTarget(target.state) : found.sql,
									);
									return true;
								},
							},
							{
								key: "Mod-Shift-f",
								preventDefault: true,
								stopPropagation: true,
								run: formatDocument,
							},
						]),
					),
					keymap.of([
						...closeBracketsKeymap,
						...completionKeymap,
						...historyKeymap,
						...defaultKeymap,
					]),
					EditorView.updateListener.of((update) => {
						if (!update.docChanged) return;
						handlers.current.onChange(update.state.doc.toString());
					}),
					chrome,
				],
			}),
		});
		view.current = instance;
		return () => {
			instance.destroy();
			view.current = null;
		};
	}, []);

	useEffect(() => {
		const instance = view.current;
		if (instance === null) return;
		const current = instance.state.doc.toString();
		// Usually this render came from our own onChange; re-dispatching would reset the cursor.
		if (current === value) return;
		instance.dispatch({
			changes: { from: 0, to: current.length, insert: value },
			selection: {
				anchor: Math.min(instance.state.selection.main.anchor, value.length),
			},
		});
	}, [value]);

	useEffect(() => {
		const instance = view.current;
		if (instance === null) return;
		instance.dispatch({
			effects: compartments.current.completion.reconfigure(completion),
		});
	}, [completion]);

	useEffect(() => {
		const instance = view.current;
		if (instance === null) return;
		instance.dispatch({
			effects: compartments.current.editable.reconfigure([
				EditorView.editable.of(!disabled),
				EditorState.readOnly.of(disabled),
			]),
		});
	}, [disabled]);

	return (
		<div
			className="sql-editor"
			ref={host}
			data-disabled={disabled}
			aria-label="SQL editor"
		/>
	);
};
