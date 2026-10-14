import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import type { JobState } from "../../../../src/lanes/jobs/contract";
import { CopyIcon, useCopy } from "../customers/copy";

const EDITORS = [
	{ id: "vscode", label: "VS Code" },
	{ id: "cursor", label: "Cursor" },
	{ id: "zed", label: "Zed" },
] as const;

export type EditorId = (typeof EDITORS)[number]["id"];

const EDITOR_KEY = "senly-studio.jobs-editor";

const DEFAULT_EDITOR: EditorId = "vscode";

const isEditorId = (value: unknown): value is EditorId =>
	EDITORS.some((editor) => editor.id === value);

const editorLabel = (editor: EditorId): string =>
	EDITORS.find((entry) => entry.id === editor)?.label ?? editor;

export const readEditorPreference = (
	storage: Pick<Storage, "getItem">,
): EditorId => {
	const stored = storage.getItem(EDITOR_KEY);
	return isEditorId(stored) ? stored : DEFAULT_EDITOR;
};

export const useEditorPreference = (): [EditorId, (next: EditorId) => void] => {
	const [editor, setEditor] = useState(() =>
		readEditorPreference(window.localStorage),
	);
	useEffect(() => {
		window.localStorage.setItem(EDITOR_KEY, editor);
	}, [editor]);
	return [editor, setEditor];
};

type FrameOrigin = "app" | "dependency" | "internal";

export type StackFrame = {
	raw: string;
	fn: string | null;
	/** The location as the trace wrote it, without line and column. */
	location: string;
	/** An absolute file path with forward slashes; null when no editor can open it. */
	path: string | null;
	line: number | null;
	column: number | null;
	origin: FrameOrigin;
};

export type StackLine =
	| { kind: "text"; text: string }
	| { kind: "frame"; frame: StackFrame };

const FRAME = /^\s*at\s+(.+?)\s*$/;
const CALL = /^(.+?)\s+\((.*)\)$/;
// Lazy, so the first `:digits` run that reaches the end wins: `C:\a.js:3:4` keeps its drive letter.
const POSITION = /^(.*?):(\d+)(?::(\d+))?$/;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const INTERNAL_LOCATION =
	/^(?:node:|bun:|internal[\\/]|native$|<anonymous>$|evalmachine)/;

const decodePath = (text: string): string => {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
};

/** `file:///C:/a.js` names `C:/a.js` and `file:///srv/a.js` names `/srv/a.js`. */
const fileUrlPath = (location: string): string => {
	const rest = decodePath(location.slice("file://".length));
	const local = rest.startsWith("localhost/")
		? rest.slice("localhost".length)
		: rest;
	return /^\/[A-Za-z]:\//.test(local) ? local.slice(1) : local;
};

const absolutePath = (location: string): string | null => {
	if (location.startsWith("file://")) return fileUrlPath(location);
	if (WINDOWS_DRIVE.test(location)) return location.replaceAll("\\", "/");
	if (location.startsWith("/")) return location;
	return null;
};

const parseLocation = (
	text: string,
): Pick<StackFrame, "location" | "path" | "line" | "column" | "origin"> => {
	const position = POSITION.exec(text);
	const location = position?.[1] ?? text;
	const line = position?.[2] === undefined ? null : Number(position[2]);
	const column = position?.[3] === undefined ? null : Number(position[3]);
	if (INTERNAL_LOCATION.test(location)) {
		return { location, path: null, line, column, origin: "internal" };
	}
	const path = absolutePath(location);
	const dependency = /[\\/]node_modules[\\/]/.test(location);
	return {
		location,
		path,
		line,
		column,
		// A frame with no line, such as `Promise.all (index 0)`, comes from the runtime.
		origin: dependency ? "dependency" : line === null ? "internal" : "app",
	};
};

/** One V8 trace line; anything that is not an `at …` frame stays text. */
export const parseStackLine = (raw: string): StackLine => {
	const frame = FRAME.exec(raw);
	const body = frame?.[1];
	if (body === undefined) return { kind: "text", text: raw };
	const call = CALL.exec(body);
	const fn = call?.[1] ?? null;
	return {
		kind: "frame",
		frame: { raw, fn, ...parseLocation(call?.[2] ?? body) },
	};
};

export const parseStack = (stack: string): StackLine[] =>
	stack
		.split(/\r?\n/)
		.filter((line) => line.trim() !== "")
		.map(parseStackLine);

/** Lines before the first `at …` frame: the error's message as the trace wrote it. */
export const traceMessageLines = (stack: string): number => {
	const lines = parseStack(stack);
	const firstFrame = lines.findIndex((line) => line.kind === "frame");
	return firstFrame === -1 ? lines.length : firstFrame;
};

/** `vscode://file/Users/a/app.ts:12:5`; null for a frame no editor can open. */
export const editorHref = (
	editor: EditorId,
	frame: Pick<StackFrame, "path" | "line" | "column">,
): string | null => {
	if (frame.path === null || frame.line === null) return null;
	const path = frame.path.startsWith("/") ? frame.path : `/${frame.path}`;
	const encoded = encodeURI(path).replace(/[?#]/g, (char) =>
		encodeURIComponent(char),
	);
	const column = frame.column === null ? "" : `:${frame.column}`;
	return `${editor}://file${encoded}:${frame.line}${column}`;
};

type ErrorHeadline = { name: string | null; message: string };

const HEADLINE = /^([A-Z][\w$.]*)(?::\s?(.*))?$/;

/** The error class comes from the trace's first line; the message prefers BullMQ's `failedReason`. */
export const errorHeadline = (
	stack: string | null,
	failedReason: string | null,
): ErrorHeadline => {
	const first = stack?.split(/\r?\n/, 1)[0]?.trim() ?? "";
	const parsed = HEADLINE.exec(first);
	const name = parsed?.[1] ?? null;
	const message = failedReason ?? parsed?.[2] ?? (name === null ? first : "");
	return { name, message };
};

type AttemptOutcome = "failed" | "succeeded" | "running";

export type Attempt = {
	number: number;
	outcome: AttemptOutcome;
	/** Null when the queue's trace limit dropped this attempt's trace. */
	stack: string | null;
};

/** Newest first. BullMQ appends one trace per failed attempt and may trim the oldest. */
export const attemptHistory = ({
	state,
	attemptsMade,
	stacktrace,
}: {
	state: JobState;
	attemptsMade: number;
	stacktrace: ReadonlyArray<string>;
}): Attempt[] => {
	const succeeded = state === "completed" && attemptsMade > 0;
	const failed = Math.max(
		succeeded ? attemptsMade - 1 : attemptsMade,
		stacktrace.length,
	);
	const attempts: Attempt[] = [];
	for (let number = 1; number <= failed; number += 1) {
		const index = stacktrace.length - (failed - number) - 1;
		attempts.push({
			number,
			outcome: "failed",
			stack: index < 0 ? null : (stacktrace[index] ?? null),
		});
	}
	if (succeeded) {
		attempts.push({ number: failed + 1, outcome: "succeeded", stack: null });
	}
	if (state === "active") {
		attempts.push({
			number: attempts.length + 1,
			outcome: "running",
			stack: null,
		});
	}
	return attempts.reverse();
};

export const EditorSelect = ({
	editor,
	onChange,
}: {
	editor: EditorId;
	onChange: (next: EditorId) => void;
}): ReactElement => (
	<Select
		value={editor}
		onValueChange={(next: unknown) => {
			if (isEditorId(next)) onChange(next);
		}}
	>
		<SelectTrigger
			size="sm"
			className="jobs-editor-select"
			aria-label={`Open in ${editorLabel(editor)}, editor for stack frames`}
		>
			<SelectValue>
				{(selected: unknown) =>
					`Open in ${isEditorId(selected) ? editorLabel(selected) : "editor"}`
				}
			</SelectValue>
		</SelectTrigger>
		<SelectContent>
			{EDITORS.map((entry) => (
				<SelectItem key={entry.id} value={entry.id}>
					{entry.label}
				</SelectItem>
			))}
		</SelectContent>
	</Select>
);

export const CopyStackButton = ({
	text,
	noun,
}: {
	text: string;
	noun: string;
}): ReactElement => {
	const [copied, copy] = useCopy();
	return (
		<>
			<Button
				variant="ghost"
				size="sm"
				aria-label={`Copy ${noun}`}
				onClick={() => copy(text)}
			>
				<CopyIcon copied={copied} placement="inline-start" />
				Copy
			</Button>
			<span className="studio-visually-hidden" role="status">
				{copied ? `Copied ${noun}` : ""}
			</span>
		</>
	);
};

const frameLocation = (frame: StackFrame): string => {
	if (frame.line === null) return frame.location;
	const column = frame.column === null ? "" : `:${frame.column}`;
	return `${frame.path ?? frame.location}:${frame.line}${column}`;
};

const Frame = ({
	frame,
	editor,
}: {
	frame: StackFrame;
	editor: EditorId;
}): ReactElement => {
	const href = editorHref(editor, frame);
	const where = frameLocation(frame);
	return (
		<li className="jobs-stack__frame" data-origin={frame.origin}>
			<span className="jobs-stack__at" aria-hidden="true">
				at
			</span>
			{frame.fn === null ? null : (
				<span className="jobs-stack__fn">{frame.fn}</span>
			)}
			{href === null ? (
				<span className="jobs-stack__where">{where}</span>
			) : (
				<a
					className="jobs-stack__where jobs-stack__link"
					href={href}
					title={`Open ${where} in ${editorLabel(editor)}`}
				>
					{where}
				</a>
			)}
		</li>
	);
};

/**
 * Trace text before the first frame (the message) stays prose; frames from dependencies and the runtime are dimmed.
 * `showMessage={false}` drops that prose where a headline above already shows it.
 */
export const StackTrace = ({
	stack,
	editor,
	showMessage = true,
}: {
	stack: string;
	editor: EditorId;
	showMessage?: boolean;
}): ReactElement => {
	const lines = parseStack(stack);
	const firstFrame = lines.findIndex((line) => line.kind === "frame");
	const head = firstFrame === -1 ? lines : lines.slice(0, firstFrame);
	const frames = firstFrame === -1 ? [] : lines.slice(firstFrame);
	return (
		<div className="jobs-stack" translate="no">
			{!showMessage || head.length === 0 ? null : (
				<p className="jobs-stack__message">
					{head
						.map((line) =>
							line.kind === "text" ? line.text : line.frame.raw.trim(),
						)
						.join("\n")}
				</p>
			)}
			{frames.length === 0 ? null : (
				<ol className="jobs-stack__frames" aria-label="Stack frames">
					{frames.map((line, index) =>
						line.kind === "frame" ? (
							<Frame
								key={`${String(index)}-${line.frame.raw}`}
								frame={line.frame}
								editor={editor}
							/>
						) : (
							<li
								key={`${String(index)}-${line.text}`}
								className="jobs-stack__frame jobs-stack__frame--text"
							>
								{line.text}
							</li>
						),
					)}
				</ol>
			)}
		</div>
	);
};
