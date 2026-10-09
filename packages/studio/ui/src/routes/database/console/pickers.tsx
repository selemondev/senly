import { Button } from "@senly/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@senly/ui/dialog";
import { Input } from "@senly/ui/input";
import { Label } from "@senly/ui/label";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import type { UseMutationResult } from "@tanstack/react-query";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ReactElement } from "react";

import type {
	QueryRequest,
	QueryResult,
} from "../../../../../src/lanes/database/contract";
import { useRegisterActions } from "../../../shell/action-registry";
import type { StudioAction } from "../../../shell/action-registry";
import { useConnection } from "../../../shell/connection";
import { consoleScopeKey } from "./draft";
import {
	createHistoryStore,
	historyEntryFromRun,
	historyMeta,
	matchesNeedle,
	queryLabel,
} from "./history";
import type { HistoryEntry } from "./history";
import { createSavedStore, SAVED_NAME_MAX_CHARS } from "./saved";
import type { SavedQuery, SaveRefusal } from "./saved";

import "./pickers.css";

/* Dialogs, not palette actions: dozens of history rows would drown the ⌘K palette's commands. */

const HISTORY_HOTKEY: RawHotkey = { key: "H", mod: true, shift: true };
const SAVED_HOTKEY: RawHotkey = { key: "O", mod: true, shift: true };
const SAVE_HOTKEY: RawHotkey = { key: "S", mod: true };
const REMOVE_HOTKEY: RawHotkey = { key: "Backspace", mod: true };

/** A sentence for every refusal, so a failed save never closes the dialog as if it worked. */
const REFUSAL_NOTES: Record<SaveRefusal, string> = {
	unnamed: "Give the query a name.",
	overlong: `A name is at most ${SAVED_NAME_MAX_CHARS} characters.`,
	full: "Saved queries are full. Delete one before saving another.",
	// The refused entry lives only in this component's store, so leaving the console loses it.
	unwritable:
		"This browser refused to store it. It is listed until you leave the console — copy it out now.",
};

type PickerRow = { id: string; label: string; meta: string; sql: string };

/** Mod+Backspace removes the highlighted row, because a trash button can't nest inside a row button. */
const PickerDialog = ({
	open,
	title,
	placeholder,
	empty,
	rows,
	note,
	onOpenChange,
	onChoose,
	onRemove,
}: {
	open: boolean;
	title: string;
	placeholder: string;
	empty: string;
	rows: PickerRow[];
	note: string | null;
	onOpenChange: (open: boolean) => void;
	onChoose: (row: PickerRow) => void;
	onRemove: (row: PickerRow) => void;
}) => {
	const [needle, setNeedle] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const listId = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	// Filtering lives here so the parent doesn't re-render on every keystroke.
	const visible = rows.filter((row) =>
		matchesNeedle(`${row.label}\n${row.sql}`, needle),
	);
	const active = visible[Math.min(activeIndex, visible.length - 1)];

	useEffect(() => {
		if (!open) return;
		setNeedle("");
		setActiveIndex(0);
		inputRef.current?.focus();
	}, [open]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="studio-palette" showClose={false}>
				<DialogTitle className="studio-visually-hidden">{title}</DialogTitle>
				<Input
					spellCheck={false}
					ref={inputRef}
					placeholder={placeholder}
					value={needle}
					aria-label={placeholder}
					aria-controls={listId}
					aria-activedescendant={
						active === undefined ? undefined : `${listId}-${active.id}`
					}
					onChange={(event) => {
						setNeedle(event.target.value);
						setActiveIndex(0);
					}}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown") {
							event.preventDefault();
							setActiveIndex((index) =>
								visible.length === 0 ? 0 : (index + 1) % visible.length,
							);
						} else if (event.key === "ArrowUp") {
							event.preventDefault();
							setActiveIndex((index) =>
								visible.length === 0
									? 0
									: (index - 1 + visible.length) % visible.length,
							);
						} else if (event.key === "Enter") {
							event.preventDefault();
							if (active === undefined) return;
							onOpenChange(false);
							onChoose(active);
						} else if (
							event.key === "Backspace" &&
							(event.metaKey || event.ctrlKey)
						) {
							event.preventDefault();
							if (active !== undefined) onRemove(active);
						}
					}}
				/>
				<div className="studio-palette__list" id={listId} role="listbox">
					{visible.length === 0 ? (
						<p className="studio-palette__empty">{empty}</p>
					) : (
						visible.map((row) => (
							<button
								type="button"
								key={row.id}
								id={`${listId}-${row.id}`}
								role="option"
								aria-selected={row.id === active?.id}
								data-active={row.id === active?.id ? "true" : undefined}
								className="studio-palette__item studio-picker__row"
								title={row.sql}
								onMouseMove={() => setActiveIndex(visible.indexOf(row))}
								onClick={() => {
									onOpenChange(false);
									onChoose(row);
								}}
							>
								<span className="studio-picker__label" translate="no">
									{row.label}
								</span>
								<span className="studio-picker__meta">{row.meta}</span>
							</button>
						))
					)}
				</div>
				<p className="studio-picker__hint">
					{note ??
						`Enter loads it into the editor · ${formatForDisplay(
							REMOVE_HOTKEY,
						)} removes it`}
				</p>
			</DialogContent>
		</Dialog>
	);
};

const SaveDialog = ({
	open,
	suggestion,
	note,
	onOpenChange,
	onSave,
}: {
	open: boolean;
	suggestion: string;
	note: string | null;
	onOpenChange: (open: boolean) => void;
	onSave: (name: string) => void;
}) => {
	const [name, setName] = useState(suggestion);
	// State, not a ref: Base UI mounts the popup a commit after `open` flips, so a ref is still null then.
	// `setInput` is stable; an inline ref callback re-attaches every render and re-selects over typing.
	const [input, setInput] = useState<HTMLInputElement | null>(null);
	const fieldId = useId();
	const hintId = useId();

	// Read through a ref so only opening the dialog seeds the name, not every editor keystroke.
	const suggestionRef = useRef(suggestion);
	suggestionRef.current = suggestion;
	// The seed this open must select, compared against the DOM rather than the current name.
	const seedRef = useRef("");
	const pendingRef = useRef(false);
	useEffect(() => {
		pendingRef.current = open;
		if (!open) return;
		seedRef.current = suggestionRef.current;
		setName(seedRef.current);
	}, [open]);

	/*
	 * Selects once the input is attached and holds the seed, because those arrive in no fixed order.
	 * `pendingRef` is armed only by an open, so this never selects over the reader's typing.
	 */
	useEffect(() => {
		if (!pendingRef.current || input === null) return;
		if (input.value !== seedRef.current) return;
		pendingRef.current = false;
		input.focus();
		// Select so typing a name replaces the suggestion instead of appending to it.
		input.select();
	}, [input, name]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="studio-palette" showClose={false}>
				<DialogTitle className="studio-picker__title">
					Save this query
				</DialogTitle>
				<Label htmlFor={fieldId}>Name</Label>
				<Input
					ref={setInput}
					id={fieldId}
					maxLength={SAVED_NAME_MAX_CHARS}
					value={name}
					aria-describedby={hintId}
					aria-invalid={note === null ? undefined : true}
					onChange={(event) => setName(event.target.value)}
					onKeyDown={(event) => {
						if (event.key !== "Enter") return;
						event.preventDefault();
						onSave(name);
					}}
				/>
				<p
					className="studio-picker__hint studio-picker__hint--field"
					id={hintId}
				>
					{note ?? "A name already in use updates that query."}
				</p>
				<div className="studio-picker__actions">
					<Button
						variant="outline"
						size="sm"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					{/* Never disabled for an empty name: the hint says why, which a greyed button can't. */}
					<Button size="sm" onClick={() => onSave(name)}>
						Save query
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
};

export const ConsolePickers = ({
	sql,
	onLoad,
	runner,
}: {
	sql: string;
	onLoad: (next: string) => void;
	runner: UseMutationResult<QueryResult, Error, QueryRequest>;
}): ReactElement => {
	const { handshake } = useConnection();
	const scope = consoleScopeKey(handshake);

	const historyStore = useMemo(
		() => createHistoryStore({ storage: window.localStorage, scope }),
		[scope],
	);
	const savedStore = useMemo(
		() => createSavedStore({ storage: window.localStorage, scope }),
		[scope],
	);

	const [entries, setEntries] = useState<HistoryEntry[]>(() =>
		historyStore.list(),
	);
	const [queries, setQueries] = useState<SavedQuery[]>(() => savedStore.list());
	const [open, setOpen] = useState<"history" | "saved" | "save" | null>(null);
	const [saveNote, setSaveNote] = useState<string | null>(null);

	useEffect(() => {
		setEntries(historyStore.list());
		setQueries(savedStore.list());
	}, [historyStore, savedStore]);

	// `runId` is new per submission, so a re-render after settling can't record a run twice.
	const recordedRef = useRef("");
	const { data, error, status, submittedAt, variables } = runner;
	useEffect(() => {
		if (status !== "success" && status !== "error") return;
		if (variables === undefined) return;
		if (recordedRef.current === variables.runId) return;
		recordedRef.current = variables.runId;
		setEntries(
			historyStore.record(
				historyEntryFromRun({
					id: variables.runId,
					sql: variables.sql,
					at: submittedAt,
					elapsedMs: Math.max(0, Date.now() - submittedAt),
					result: status === "success" ? data : null,
					error: status === "error" ? error : null,
				}),
			),
		);
	}, [status, variables, data, error, submittedAt, historyStore]);

	const save = useCallback(
		(name: string) => {
			const result = savedStore.save({
				id: crypto.randomUUID(),
				name,
				sql,
				at: Date.now(),
			});
			setQueries(result.list);
			if (result.refused !== null) {
				setSaveNote(REFUSAL_NOTES[result.refused]);
				return;
			}
			setSaveNote(null);
			setOpen(null);
		},
		[savedStore, sql],
	);

	const actions = useMemo<StudioAction[]>(
		() => [
			{
				id: "console.history",
				label: "Query history",
				group: "SQL console",
				hotkey: HISTORY_HOTKEY,
				keywords: ["history", "recent", "runs", "sql"],
				run: () => setOpen("history"),
			},
			{
				id: "console.saved",
				label: "Saved queries",
				group: "SQL console",
				hotkey: SAVED_HOTKEY,
				keywords: ["saved", "bookmark", "sql"],
				run: () => setOpen("saved"),
			},
			{
				id: "console.save",
				label: "Save this query…",
				group: "SQL console",
				hotkey: SAVE_HOTKEY,
				keywords: ["save", "bookmark", "sql"],
				run: () => {
					setSaveNote(null);
					setOpen("save");
				},
			},
		],
		[],
	);
	useRegisterActions(actions);

	// Memoised because the parent re-renders on every editor keystroke.
	const history = useMemo<PickerRow[]>(
		() =>
			entries.map((entry) => ({
				id: entry.id,
				label: queryLabel(entry.sql),
				meta: `${new Date(entry.at).toLocaleTimeString()} · ${historyMeta(entry)}`,
				sql: entry.sql,
			})),
		[entries],
	);
	const saved = useMemo<PickerRow[]>(
		() =>
			queries.map((query) => ({
				id: query.id,
				label: query.name,
				meta: queryLabel(query.sql),
				sql: query.sql,
			})),
		[queries],
	);

	return (
		<>
			<Button variant="ghost" size="sm" onClick={() => setOpen("history")}>
				History
			</Button>
			<Button variant="ghost" size="sm" onClick={() => setOpen("saved")}>
				Saved
			</Button>
			<PickerDialog
				open={open === "history"}
				title="Query history"
				placeholder="Search query history…"
				empty="Nothing has run here yet."
				rows={history}
				note={
					historyStore.persisted()
						? null
						: "This browser is refusing to store history, so this list ends with the tab."
				}
				onOpenChange={(next) => setOpen(next ? "history" : null)}
				onChoose={(row) => onLoad(row.sql)}
				onRemove={(row) => setEntries(historyStore.remove(row.id))}
			/>
			<PickerDialog
				open={open === "saved"}
				title="Saved queries"
				placeholder="Search saved queries…"
				empty={`No saved queries yet. ${formatForDisplay(SAVE_HOTKEY)} saves the editor's contents.`}
				rows={saved}
				note={null}
				onOpenChange={(next) => setOpen(next ? "saved" : null)}
				onChoose={(row) => onLoad(row.sql)}
				onRemove={(row) => setQueries(savedStore.remove(row.id))}
			/>
			<SaveDialog
				open={open === "save"}
				suggestion={queryLabel(sql).slice(0, 40)}
				note={saveNote}
				onOpenChange={(next) => setOpen(next ? "save" : null)}
				onSave={save}
			/>
		</>
	);
};
