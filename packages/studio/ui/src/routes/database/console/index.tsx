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

// Lazy because CodeMirror, the grammar and the formatter are too heavy to load at boot.
const SqlEditor = lazy(() =>
	import("./editor").then((module) => ({ default: module.SqlEditor })),
);

/** Pixel bounds for the editor pane, so neither half can be dragged away. */
const MIN_EDITOR_HEIGHT = 120;
const MAX_EDITOR_HEIGHT = 720;
const DEFAULT_EDITOR_HEIGHT = 260;
const DRAG_STEP = 24;

/** Below this the results pane shows only its header and count bar, with no rows. */
const MIN_RESULTS_HEIGHT = 160;

const NOTICE_MS = 4_000;

const ELAPSED_TICK_MS = 100;

/** Overlays that handle Esc themselves; Base UI mounts them only while open, so finding one means one is open. */
const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** Tenths of a second: visible movement, not a blur of digits. */
const elapsedLabel = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

const splitSlot = (scope: string): string =>
	`senly-studio.console.split.${scope}`;

const clampHeight = (value: number, max: number): number =>
	Math.min(max, Math.max(MIN_EDITOR_HEIGHT, Math.round(value)));

/** Falls back to the default height when storage throws, because this runs during render. */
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
	// Paired with its scope (see `seedScoped`) so a re-pair can't write one app's height into another's slot.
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
	// Focus target when the write sheet closes: Run became Cancel and the editor was disabled, so focus would hit <body>.
	const editorFocusTarget = useCallback(
		(): HTMLElement | null =>
			editorRef.current?.querySelector<HTMLElement>(".cm-content") ?? null,
		[],
	);

	// Caps the editor by the space left for results; the bar is measured because it wraps.
	// CSS can't reserve this: grid sizes the fixed editor track first, so a results floor overflows the shell.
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
		// When both floors can't fit, the editor keeps its minimum and results take what's left.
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

	// A short window caps the rendered height without overwriting the reader's stored choice.
	const editorTrack = Math.min(split.value, editorMax);

	// A shared link is a seed: adopt it, then strip it so a reload shows what the reader typed since.
	useEffect(() => {
		const seed = search.sql;
		if (seed === undefined) return;
		setSql(seed);
		void navigate({ search: { sql: undefined }, replace: true });
	}, [search.sql, setSql, navigate]);

	// A refused write is ignored: the drag already applied, and there's no caller to report to.
	useEffect(() => {
		writeStored(
			window.localStorage,
			splitSlot(split.scope),
			String(split.value),
		);
	}, [split.scope, split.value]);

	// `mutate` is stable, while `runner` is a new object every render and would rebuild these callbacks.
	const runMutate = runner.mutate;
	const cancelMutate = canceller.mutate;

	// Guards two Mod+Enter presses in one tick: the keymap ignores `disabled` and `isPending` lags a render.
	// A second mutation would orphan the first run on a pooled connection that Cancel can no longer reach.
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
			// No timeout or row limit is sent, so the lane's defaults stay the only policy.
			// Only a confirming resubmission carries the token; without one the lane answers with a preview.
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

	// Deferred so a fast query doesn't flash the skeleton; behaviour still keys on `isPending`.
	const showPending = useDeferredPending(runner.isPending);

	// A 100ms interval, not per frame: it's a readout, not an animation.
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

	// Esc cancels the run but stands down while an overlay is open, so overlays keep their own Esc.
	// The editor is disabled during a run, so its Esc bindings can't clash.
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

	// Opened by a `confirmation_required` rejection; the confirmation, not a second button, is the gate.
	const [confirming, setConfirming] = useState<ConfirmingWrite | null>(null);
	const rejection = runner.error;
	const runVariables = runner.variables;
	useEffect(() => {
		if (rejection === null || runVariables === undefined) return;
		const preview = sheetPreview(rejection);
		if (preview !== null) {
			// The token is bound to the exact document, so hold that text, not the possibly edited draft.
			setConfirming({ sql: runVariables.sql, preview });
			return;
		}
		// A dead token closes the sheet so the panel underneath can say what to do next.
		if (
			rejection instanceof DatabaseLaneError &&
			(rejection.code === "schema_drift" ||
				rejection.code === "confirmation_expired")
		) {
			setConfirming(null);
		}
	}, [rejection, runVariables]);

	// Re-sends the exact document the token was issued for, through the same mutation.
	const confirmWrite = useCallback(() => {
		if (confirming === null) return;
		const { sql, preview } = confirming;
		setConfirming(null);
		run(sql, preview.token);
	}, [confirming, run]);

	const dismissWrite = useCallback(() => {
		setConfirming(null);
	}, []);

	// The sheet owns preview rejections, so the panel shows no error while it is up or after a dismissal.
	const error = useMemo(() => {
		if (confirming !== null || sheetPreview(runner.error) !== null) return null;
		return consoleRunError(runner.error);
	}, [confirming, runner.error]);

	return (
		<div
			className="sql-console"
			ref={shellRef}
			// Inline because `CSSProperties` can't take a custom property without an `as`.
			style={{ gridTemplateRows: `auto ${editorTrack}px auto 1fr` }}
		>
			<header className="sql-console__bar" ref={barRef}>
				{/* One slot: Run, or Cancel while a run is in flight, since there is only ever one run to address. */}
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
							title="Run this query · Mod+Enter"
							onClick={() => run(sql)}
							// Not gated on `handshake.readOnly`: a read-only connector still runs reads, and the lane refuses writes.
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
				{/* The run's age sits here, not in Cancel, so the button's width and accessible name stay stable. */}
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

			{/* Portalled; its modal overlay is what stands down the console's own Esc. */}
			<WriteConfirmSheet
				confirming={confirming}
				onConfirm={confirmWrite}
				onDismiss={dismissWrite}
				returnFocus={editorFocusTarget}
			/>
		</div>
	);
};
