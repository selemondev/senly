/**
 * The SQL console: an editor over a results panel, with a divider the
 * reader can move.
 *
 * The editor is lazy. It is the only component in Studio that carries a
 * six-figure byte count (CodeMirror plus the Postgres grammar plus the
 * formatter), and the shell's whole reason for choosing CodeMirror over
 * Monaco was a boot budget — so it loads when the console is opened, not
 * when the app starts. Every other route stays eagerly loaded.
 */
import { Button } from "@senly/ui/button";
import { getRouteApi } from "@tanstack/react-router";
import { Link2, Play } from "lucide-react";
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";

import { DatabaseLaneError } from "../../../lib/database-client";
import {
	useCancelQuery,
	useRunQuery,
	useSchemaSnapshot,
} from "../../../lib/queries";
import { useConnection } from "../../../shell/connection";
import { useDatabaseClient } from "../client";
import { consoleRunError } from "../errors";
import { WriteConfirmSheet, sheetPreview } from "./confirm";
import type { ConfirmingWrite } from "./confirm";
import { consoleScopeKey, seedScoped, useSqlDraft } from "./draft";
import type { Scoped } from "./draft";
import { useDeferredPending } from "./pending";
import { ConsolePickers } from "./pickers";
import { QueryResults } from "./results";
import { shareableSearch } from "./search";
import { readStored, writeStored } from "./storage";

import "./console.css";

const route = getRouteApi("/database/console");

const SqlEditor = lazy(() =>
	import("./editor").then((module) => ({ default: module.SqlEditor })),
);

/** Pixel bounds for the editor pane, so neither half can be dragged away. */
const MIN_EDITOR_HEIGHT = 120;
const MAX_EDITOR_HEIGHT = 720;
const DEFAULT_EDITOR_HEIGHT = 260;
const DRAG_STEP = 24;

/**
 * Kept clear for the results pane. Below this the pane is only its own
 * chrome — a column header and a row-count bar with no rows under them.
 */
const MIN_RESULTS_HEIGHT = 160;

/** How long the toolbar's copy-link confirmation stays up. */
const NOTICE_MS = 4_000;

/** How often the in-flight elapsed readout is repainted. */
const ELAPSED_TICK_MS = 100;

/**
 * Overlays that own `Esc` themselves. Base UI mounts a popup only while it
 * is open, so finding one is finding an open palette, picker, save dialog or
 * export menu — and the console's own `Esc` stands down under it.
 */
const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** Tenths of a second: movement a glance can see, not a blur of digits. */
const elapsedLabel = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

const splitSlot = (scope: string): string =>
	`senly-studio.console.split.${scope}`;

const clampHeight = (value: number, max: number): number =>
	Math.min(max, Math.max(MIN_EDITOR_HEIGHT, Math.round(value)));

/**
 * An origin that refuses storage throws from `getItem` too, and this runs
 * inside a render — a refused read is the same answer as no stored height:
 * the default, rather than an error boundary over the whole console.
 */
const storedHeight = (scope: string): number => {
	const stored = Number.parseInt(
		readStored(window.localStorage, splitSlot(scope)) ?? "",
		10,
	);
	return Number.isNaN(stored)
		? DEFAULT_EDITOR_HEIGHT
		: clampHeight(stored, MAX_EDITOR_HEIGHT);
};

export const SqlConsolePage = (): ReactElement => {
	const client = useDatabaseClient();
	const { handshake } = useConnection();
	const snapshot = useSchemaSnapshot(client);
	const search = route.useSearch();
	const navigate = route.useNavigate();

	const scope = consoleScopeKey(handshake);
	const { sql, setSql } = useSqlDraft(scope);
	const runner = useRunQuery(client);
	const canceller = useCancelQuery(client);
	const runIdRef = useRef("");
	const [notice, setNotice] = useState("");
	// The split is stored per app, and a re-pair can swap the app under a
	// mounted console, so the height and the scope it was read under travel
	// as one object — see `seedScoped`. Seeded once, this page would write
	// the previous app's height into the new app's slot.
	const [heldSplit, setHeldSplit] = useState<Scoped<number>>(() => ({
		scope,
		value: storedHeight(scope),
	}));
	const split = seedScoped(heldSplit, scope, storedHeight);
	if (split !== heldSplit) setHeldSplit(split);
	const setSplit = useCallback((next: number): void => {
		setHeldSplit((current) => ({ scope: current.scope, value: next }));
	}, []);
	const shellRef = useRef<HTMLDivElement>(null);
	const barRef = useRef<HTMLElement>(null);
	const dividerRef = useRef<HTMLDivElement>(null);
	const editorRef = useRef<HTMLElement>(null);
	// Where focus lands when the write sheet closes. Neither thing that
	// opened it can take it back: Run was swapped for Cancel while the
	// preview ran, and the editor was disabled — so without this, focus
	// falls to <body>. The editor is where the reader acts next.
	const editorFocusTarget = useCallback(
		(): HTMLElement | null =>
			editorRef.current?.querySelector<HTMLElement>(".cm-content") ?? null,
		[],
	);

	// The editor's ceiling is the space there actually is, not a constant.
	// At 1280x900 the shell is 811px, and a 720px editor plus the bar and
	// the divider leaves the results track 40px: its header and count bar,
	// no rows. The bar is measured rather than assumed because it wraps,
	// and the shell is only part of the window.
	//
	// This reservation cannot live in the stylesheet. Grid sizes the fixed
	// editor track before the `1fr` results track and never shrinks it
	// back, so a `minmax(160px, 1fr)` results row overflows the
	// `overflow: hidden` shell instead of making the editor yield — the
	// same relocation a `min-height` floor on the pane produces.
	const [editorMax, setEditorMax] = useState(MAX_EDITOR_HEIGHT);
	const measure = useCallback((): void => {
		const shell = shellRef.current;
		const bar = barRef.current;
		const divider = dividerRef.current;
		if (shell === null || bar === null || divider === null) return;
		const spare =
			shell.clientHeight -
			bar.offsetHeight -
			divider.offsetHeight -
			MIN_RESULTS_HEIGHT;
		// A window too short for both floors keeps the editor's minimum and
		// lets the results track take the remainder, which `1fr` floors at
		// zero rather than going negative. The editor is where the reader is
		// typing, and nothing can show both halves in that space.
		setEditorMax(
			Math.min(MAX_EDITOR_HEIGHT, Math.max(MIN_EDITOR_HEIGHT, spare)),
		);
	}, []);

	useEffect(() => {
		const shell = shellRef.current;
		if (shell === null) return;
		// Fires once on observe, so this is also the first measurement.
		const observer = new ResizeObserver(measure);
		observer.observe(shell);
		return () => observer.disconnect();
	}, [measure]);

	// The stored split is the reader's preference and is left alone: a short
	// window caps what is rendered, it does not rewrite what they chose.
	const editorTrack = Math.min(split.value, editorMax);

	// A shared link is a seed, not state: adopt it, then strip it, so the
	// next reload shows what the reader has since typed.
	useEffect(() => {
		const seed = search.sql;
		if (seed === undefined) return;
		setSql(seed);
		void navigate({ search: { sql: undefined }, replace: true });
	}, [search.sql, setSql, navigate]);

	// The refusal is dropped on purpose: a height that will not persist is
	// not worth a word to the reader, and this effect has no caller to throw
	// to — the drag has already applied to the pane the reader is looking at.
	useEffect(() => {
		writeStored(
			window.localStorage,
			splitSlot(split.scope),
			String(split.value),
		);
	}, [split.scope, split.value]);

	// `runner.mutate` rather than `runner`: the hook returns a fresh result
	// object every render, so depending on it would rebuild these callbacks
	// on every keystroke and make the editor reassign its handler ref each
	// time. `mutate` is stable for the mutation's life.
	const runMutate = runner.mutate;
	const cancelMutate = canceller.mutate;

	// The editor's keymap invokes its command whatever the toolbar's
	// `disabled` says, and `isPending` is render state that two Mod+Enter
	// presses in one tick would both read as `false`. Unguarded, the second
	// press builds a second mutation, TanStack detaches the first, and the
	// abandoned run holds one of the app's pooled connections until the
	// lane's per-statement timeout — with `runIdRef` already overwritten,
	// so Cancel no longer addresses it.
	const pendingRef = useRef(false);
	useEffect(() => {
		if (!runner.isPending) pendingRef.current = false;
	}, [runner.isPending]);

	const run = useCallback(
		(text: string, confirmationToken?: string): void => {
			if (pendingRef.current) return;
			const trimmed = text.trim();
			if (trimmed === "") return;
			pendingRef.current = true;
			const runId = crypto.randomUUID();
			runIdRef.current = runId;
			// No timeout or row limit is sent: the lane's defaults are the
			// policy, and a knob here would be a second one. The token rides
			// only a confirming resubmission — a first ask without one is
			// what makes that ask a preview and not a write.
			runMutate(
				confirmationToken === undefined
					? { sql: trimmed, runId }
					: { sql: trimmed, runId, confirmationToken },
			);
		},
		[runMutate],
	);

	const cancel = useCallback((): void => {
		if (runIdRef.current === "") return;
		cancelMutate(runIdRef.current);
	}, [cancelMutate]);

	const share = useCallback((): void => {
		const target = shareableSearch(sql);
		if (target.sql === undefined) {
			void navigator.clipboard.writeText(sql).then(
				() => setNotice("Too long for a link — the SQL is on your clipboard."),
				() => setNotice("The browser refused the clipboard."),
			);
			return;
		}
		const url = new URL(window.location.href);
		url.search = new URLSearchParams({ sql: target.sql }).toString();
		void navigator.clipboard.writeText(url.toString()).then(
			() => setNotice("Link copied."),
			() => setNotice("The browser refused the clipboard."),
		);
	}, [sql]);

	useEffect(() => {
		if (notice === "") return;
		const timer = window.setTimeout(() => setNotice(""), NOTICE_MS);
		return () => window.clearTimeout(timer);
	}, [notice]);

	// What the surfaces draw, as opposed to what the run is doing: a
	// fixture query answers in milliseconds, and wiring the swap and the
	// skeleton straight to `isPending` flashed both. Behaviour stays on
	// `isPending` — the editor's lock, `Esc`, and the re-entry guard are
	// about the run, not about what is on screen.
	const showPending = useDeferredPending(runner.isPending);

	// The toolbar's readout, repainted on a timer rather than per frame: it
	// is a number a reader checks, not an animation. `submittedAt` is the
	// mutation's own clock, so the count is the run's age and not this
	// effect's. The interval is cleared when the run settles and when the
	// page unmounts — a console left open would otherwise keep ticking.
	const [elapsedMs, setElapsedMs] = useState(0);
	const submittedAt = runner.submittedAt;
	useEffect(() => {
		if (!runner.isPending) return;
		setElapsedMs(Date.now() - submittedAt);
		const timer = window.setInterval(
			() => setElapsedMs(Date.now() - submittedAt),
			ELAPSED_TICK_MS,
		);
		return () => window.clearInterval(timer);
	}, [runner.isPending, submittedAt]);

	// `Esc` cancels the run in flight. The listener is on `window` in the
	// bubble phase and stands down while any portalled overlay is mounted,
	// so the palette, the pickers, the save dialog and the export menu keep
	// the key they already close on. The editor needs no exemption: it is
	// disabled for exactly as long as a run is pending, so none of
	// CodeMirror's own `Esc` bindings are live while this one is bound.
	useEffect(() => {
		if (!runner.isPending) return;
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (document.querySelector(OVERLAY_SELECTOR) !== null) return;
			event.preventDefault();
			cancel();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [runner.isPending, cancel]);

	const startDrag = useCallback(
		(event: ReactPointerEvent): void => {
			const shell = shellRef.current;
			if (shell === null) return;
			event.preventDefault();
			const top = shell.getBoundingClientRect().top;
			const onMove = (moved: PointerEvent): void => {
				setSplit(clampHeight(moved.clientY - top, editorMax));
			};
			const onUp = (): void => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
			};
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
		},
		[setSplit, editorMax],
	);

	// The write the sheet is holding, opened by a `confirmation_required`
	// rejection rather than by any control: the Run button does not change,
	// because the confirmation — not a second button — is the gate.
	const [confirming, setConfirming] = useState<ConfirmingWrite | null>(null);
	const rejection = runner.error;
	const runVariables = runner.variables;
	useEffect(() => {
		if (rejection === null || runVariables === undefined) return;
		const preview = sheetPreview(rejection);
		if (preview !== null) {
			// The token is bound to the exact document that earned it, so
			// the sheet holds that text — not the editor's draft, which may
			// have moved on while the sheet was open.
			setConfirming({ sql: runVariables.sql, preview });
			return;
		}
		// A dead token takes the sheet with it: the panel underneath holds
		// the sentence that says what to do next, which the sheet cannot.
		if (
			rejection instanceof DatabaseLaneError &&
			(rejection.code === "schema_drift" ||
				rejection.code === "confirmation_expired")
		) {
			setConfirming(null);
		}
	}, [rejection, runVariables]);

	// Confirming sends the document the token was issued for — the same
	// text, byte for byte — with the token riding it. The pending
	// deferral, the re-entry guard and Cancel all apply unchanged: this is
	// the same mutation with one more field, not a second path.
	const confirmWrite = useCallback(() => {
		if (confirming === null) return;
		const { sql, preview } = confirming;
		setConfirming(null);
		run(sql, preview.token);
	}, [confirming, run]);

	const dismissWrite = useCallback(() => {
		setConfirming(null);
	}, []);

	// `QueryResults` hands the panel this error and nothing else, so which
	// surface refused the run rides on the error's own type — see
	// `consoleRunError`. A preview-carrying rejection is the sheet's, not
	// the panel's: while the sheet is up the panel keeps whatever it had,
	// and a dismissal does not turn a write the reader declined into an
	// error — the panel returns to its idle sentence instead. The drift and
	// expiry copy lands only after the effect above has brought the sheet
	// down.
	const error = useMemo(() => {
		if (confirming !== null || sheetPreview(runner.error) !== null) return null;
		return consoleRunError(runner.error);
	}, [confirming, runner.error]);

	return (
		<div
			className="sql-console"
			ref={shellRef}
			// The row height is written inline rather than through a custom
			// property: `CSSProperties` has no room for one without an `as`,
			// and the grid template is the thing that actually changes.
			style={{ gridTemplateRows: `auto ${editorTrack}px auto 1fr` }}
		>
			<header className="sql-console__bar" ref={barRef}>
				{/* One slot, one action: Run until a run is in flight, then the
				  Cancel for that run. A disabled Run standing beside a live
				  Cancel makes the reader work out which of the two is theirs,
				  and there is only ever one run to address. The slot reserves
				  its width in `console.css`, so the swap moves nothing to its
				  right. */}
				<div className="sql-console__action">
					{showPending ? (
						<Button
							size="sm"
							variant="outline"
							onClick={cancel}
							aria-busy="true"
							title="Stop this run on the connector · Esc"
						>
							<span
								className="sql-console__spinner"
								aria-hidden="true"
								data-icon="inline-start"
							/>
							Cancel
						</Button>
					) : (
						<Button
							size="sm"
							// The chip is gone from the label, so the shortcut lives
							// here — the same place Cancel carries its `Esc`.
							title="Run this query · Mod+Enter"
							onClick={() => run(sql)}
							// `handshake.readOnly` deliberately gates nothing here. The
							// console only reads, and it reads inside the lane's
							// `begin read only` transaction, so a read-only connector is
							// exactly where it is most useful. Do not copy the
							// `disabled={handshake.readOnly}` pattern from the customers
							// pages onto this button.
							disabled={sql.trim() === ""}
						>
							<Play size={14} aria-hidden="true" data-icon="inline-start" />
							Run
						</Button>
					)}
				</div>
				<ConsolePickers sql={sql} onLoad={setSql} runner={runner} />
				<Button
					size="sm"
					variant="ghost"
					onClick={share}
					disabled={sql.trim() === ""}
				>
					<Link2 size={14} aria-hidden="true" data-icon="inline-start" />
					Copy link
				</Button>
				{/* The run's age lives here rather than inside Cancel: a label
				  that grows by a digit is a button that changes width, and a
				  name that changed ten times a second would be announced as ten
				  different controls. `aria-busy` on Cancel carries "still going"
				  to a screen reader; these digits are for eyes. The notice is
				  announced by the results panel's status region — the console's
				  one live region — so this line is only what the eye reads. */}
				<span className="sql-console__notice">
					{showPending ? (
						<span className="sql-console__elapsed" aria-hidden="true">
							Running… {elapsedLabel(elapsedMs)}
						</span>
					) : (
						notice
					)}
				</span>
			</header>

			<section className="sql-console__editor" ref={editorRef}>
				<Suspense
					fallback={
						<div className="sql-console__editor-loading" aria-hidden="true" />
					}
				>
					<SqlEditor
						value={sql}
						schema={snapshot.data ?? null}
						disabled={runner.isPending}
						onChange={setSql}
						onRun={run}
					/>
				</Suspense>
			</section>

			<div
				className="sql-console__divider"
				ref={dividerRef}
				role="separator"
				aria-orientation="horizontal"
				aria-label="Resize the editor"
				aria-valuenow={editorTrack}
				aria-valuemin={MIN_EDITOR_HEIGHT}
				aria-valuemax={editorMax}
				tabIndex={0}
				onPointerDown={startDrag}
				onKeyDown={(event) => {
					// A mouse-only divider in a keyboard-first app is a bug.
					if (event.key === "ArrowUp") {
						event.preventDefault();
						setSplit(clampHeight(editorTrack - DRAG_STEP, editorMax));
					} else if (event.key === "ArrowDown") {
						event.preventDefault();
						setSplit(clampHeight(editorTrack + DRAG_STEP, editorMax));
					}
				}}
			/>

			<section className="sql-console__results">
				<QueryResults
					result={runner.data ?? null}
					error={error}
					running={showPending}
					announcement={notice}
				/>
			</section>

			{/* Portalled: the sheet is not part of the split, and its modal
			    overlay is what stands the console's own `Esc` down above. */}
			<WriteConfirmSheet
				confirming={confirming}
				onConfirm={confirmWrite}
				onDismiss={dismissWrite}
				returnFocus={editorFocusTarget}
			/>
		</div>
	);
};
