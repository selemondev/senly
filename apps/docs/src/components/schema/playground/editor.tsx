"use client";

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import {
	bracketMatching,
	indentUnit,
	syntaxHighlighting,
} from "@codemirror/language";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import {
	Decoration,
	type DecorationSet,
	drawSelection,
	EditorView,
	keymap,
	lineNumbers,
} from "@codemirror/view";
import { useEffect, useRef } from "react";

import { sourceHighlighter } from "./code-theme";

const setErrorLine = StateEffect.define<number | null>();

const errorLineMark = Decoration.line({
	class: "schema-playground__error-line",
});

const errorLineField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(marks, transaction) {
		let next = marks.map(transaction.changes);
		for (const effect of transaction.effects) {
			if (!effect.is(setErrorLine)) continue;
			const { doc } = transaction.state;
			next =
				effect.value === null
					? Decoration.none
					: Decoration.set(
							errorLineMark.range(
								doc.line(Math.min(Math.max(effect.value, 1), doc.lines)).from,
							),
						);
		}
		return next;
	},
	provide: (field) => EditorView.decorations.from(field),
});

// Matches the static snapshot (playground.css `.schema-playground__code`) so mounting moves nothing.
const editorTheme = EditorView.theme({
	"&": { height: "100%", backgroundColor: "transparent", color: "#24292e" },
	"&.cm-focused": { outline: "none" },
	".cm-scroller": {
		fontFamily: "var(--font-mono)",
		fontSize: "0.8125rem",
		lineHeight: "1.7",
		overflow: "auto",
	},
	".cm-content": { padding: "1rem 0", caretColor: "#24292e" },
	".cm-line": { padding: "0 1.25rem 0 0" },
	".cm-gutters": {
		backgroundColor: "var(--color-fd-card)",
		border: "none",
		color: "var(--color-fd-muted-foreground)",
	},
	".cm-lineNumbers .cm-gutterElement": {
		boxSizing: "border-box",
		minWidth: "3rem",
		padding: "0 1.25rem 0 0",
		textAlign: "right",
	},
	".cm-cursor": { borderLeftColor: "#24292e" },
	"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
		{ backgroundColor: "rgb(3 102 214 / 0.16)" },
	".cm-matchingBracket": {
		backgroundColor: "rgb(52 208 88 / 0.25)",
		outline: "none",
	},
});

/** The longest shared start and end of two strings, as the one change that turns `from` into `to`. */
function minimalChange(from: string, to: string) {
	let start = 0;
	const limit = Math.min(from.length, to.length);
	while (start < limit && from[start] === to[start]) start += 1;
	let end = 0;
	while (
		end < limit - start &&
		from[from.length - 1 - end] === to[to.length - 1 - end]
	)
		end += 1;
	return {
		from: start,
		to: from.length - end,
		insert: to.slice(start, to.length - end),
	};
}

export default function SchemaEditor({
	value,
	onChange,
	error,
	label,
}: {
	value: string;
	onChange: (value: string) => void;
	/** The latest error, or null. Each new error object marks its line again, even when the number repeats. */
	error: { line?: number } | null;
	label: string;
}) {
	const hostRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;
	const initialValue = useRef(value);

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const view = new EditorView({
			parent: host,
			state: EditorState.create({
				doc: initialValue.current,
				extensions: [
					lineNumbers(),
					history(),
					drawSelection(),
					bracketMatching(),
					indentUnit.of("\t"),
					keymap.of([...defaultKeymap, ...historyKeymap]),
					javascript({ typescript: true }),
					syntaxHighlighting(sourceHighlighter),
					errorLineField,
					editorTheme,
					EditorView.contentAttributes.of({
						"aria-label": label,
						spellcheck: "false",
						autocapitalize: "off",
						autocorrect: "off",
					}),
					EditorView.updateListener.of((update) => {
						if (update.docChanged)
							onChangeRef.current(update.state.doc.toString());
					}),
				],
			}),
		});
		viewRef.current = view;
		return () => {
			view.destroy();
			viewRef.current = null;
		};
	}, [label]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		const current = view.state.doc.toString();
		if (current === value) return;
		const change = minimalChange(current, value);
		view.dispatch({
			changes: change,
			selection: { anchor: change.from + change.insert.length },
			scrollIntoView: true,
		});
	}, [value]);

	useEffect(() => {
		viewRef.current?.dispatch({
			effects: setErrorLine.of(error?.line ?? null),
		});
	}, [error]);

	return <div ref={hostRef} className="h-full" />;
}
