/**
 * The console's SQL editor.
 *
 * CodeMirror is hand-wired rather than wrapped. An `EditorView` is not a
 * React-rendered subtree, so something has to diff the `value` prop against
 * the live document and dispatch only on a real difference;
 * `@uiw/react-codemirror` would stack a second such policy on top of this
 * one and drag the `codemirror` meta-package's basic setup along with it.
 * One effect with `[]` deps owns the view's whole life and destroys it on
 * cleanup, which is exactly what React 19's strict-mode double mount wants:
 * build, destroy, build again. The three push effects below no-op while
 * `view.current` is null, which is the gap between the two.
 *
 * No colour is configured here. `SQL_TAG_STYLES` maps every highlight tag to
 * a class in `editor.css`, and the chrome CodeMirror insists on owning is
 * themed through `var(--senly-color-*)` strings that resolve at paint time.
 * A `data-senly-theme` flip on <html> therefore restyles the editor with no
 * React render and no extension reconfiguration.
 */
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

/**
 * Chrome only. Every value is a token reference carrying its light default,
 * so this object is written once and paints correctly in both themes;
 * `EditorView.theme`'s generated class is what wins the specificity fight
 * against CodeMirror's defaults.
 */
const chrome = EditorView.theme({
	"&": {
		height: "100%",
		backgroundColor: "transparent",
		color: "var(--senly-color-foreground, #131316)",
		fontSize: "var(--senly-text-base, 0.8125rem)",
	},
	"&.cm-focused": { outline: "none" },
	".cm-scroller": {
		fontFamily: "var(--senly-font-mono, ui-monospace, monospace)",
		lineHeight: "1.55",
	},
	".cm-content": {
		padding: "8px 0",
		caretColor: "var(--senly-color-foreground, #131316)",
	},
	".cm-gutters": {
		backgroundColor: "transparent",
		borderRight: "1px solid var(--senly-color-border, rgb(19 19 22 / 8%))",
		color: "var(--senly-color-disabled-foreground, #9a9aa5)",
	},
	".cm-activeLine": { backgroundColor: "var(--senly-color-muted, #f0f0f2)" },
	".cm-activeLineGutter": {
		backgroundColor: "transparent",
		color: "var(--senly-color-muted-foreground, #5f5f6f)",
	},
	".cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection":
		{ backgroundColor: "var(--senly-code-selection)" },
	".cm-placeholder": {
		color: "var(--senly-color-disabled-foreground, #9a9aa5)",
	},
	".cm-tooltip": {
		backgroundColor: "var(--senly-color-popover, #ffffff)",
		color: "var(--senly-color-popover-foreground, #131316)",
		border: "1px solid var(--senly-color-border, rgb(19 19 22 / 8%))",
		borderRadius: "var(--senly-radius-control, 0.375rem)",
		boxShadow: "var(--senly-shadow-floating, 0 8px 24px rgb(19 19 22 / 12%))",
	},
	".cm-tooltip-autocomplete > ul > li[aria-selected]": {
		backgroundColor: "var(--senly-color-accent, #f0f0f2)",
		color: "var(--senly-color-accent-foreground, #131316)",
	},
	".cm-completionDetail": {
		color: "var(--senly-color-muted-foreground, #5f5f6f)",
		fontStyle: "normal",
	},
});

/**
 * `formatDialect` and not `format`: the barrel carries every dialect this
 * connector refuses (`unsupported_dialect`, 501) and costs 75 KB gzipped
 * against 20 KB for this one. Tabs, because the repo indents with tabs.
 */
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
		// A half-typed statement has no parse, and losing the draft to a
		// formatter is worse than an unformatted draft. Leave it alone.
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
	// The view outlives every render, so its keymap reads the handlers
	// through a ref: closing over the props would run last render's `onRun`.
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
					// Keywords are static; the schema half is reconfigured
					// whenever the snapshot changes.
					sqlLanguage.data.of({
						autocomplete: keywordCompletionSource(PostgreSQL, true),
					}),
					completionSlot.of([]),
					editable.of([]),
					syntaxHighlighting(HighlightStyle.define(SQL_TAG_STYLES)),
					// Highest, because `defaultKeymap` binds Mod-Enter to
					// `insertBlankLine`. `stopPropagation` keeps the event off
					// the document listener the page's own Mod+Enter uses, so a
					// run never fires twice.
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
		// The common case is this render being caused by our own onChange,
		// where dispatching again would reset the cursor mid-keystroke.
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
