import { Button } from "@senly/ui/button";
import { CopyButton } from "@senly/ui/copy-button";
import { getRouteApi } from "@tanstack/react-router";
import { LoaderCircle, Play } from "lucide-react";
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

const MIN_EDITOR_HEIGHT = 120;
const MAX_EDITOR_HEIGHT = 720;
const DEFAULT_EDITOR_HEIGHT = 260;
const DRAG_STEP = 24;

const MIN_RESULTS_HEIGHT = 160;

const NOTICE_MS = 4_000;

const EMPTY_RUN_NOTICE = "Write a query to run.";

const EMPTY_LINK_NOTICE = "Write a query to copy its link.";

const ELAPSED_TICK_MS = 100;

const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';

const elapsedLabel = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

const splitSlot = (scope: string): string =>
	`senly-studio.console.split.${scope}`;

const clampHeight = (value: number, max: number): number =>
	Math.min(max, Math.max(MIN_EDITOR_HEIGHT, Math.round(value)));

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
	const editorFocusTarget = useCallback(
		(): HTMLElement | null =>
			editorRef.current?.querySelector<HTMLElement>(".cm-content") ?? null,
		[],
	);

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
		setEditorMax(
			Math.min(MAX_EDITOR_HEIGHT, Math.max(MIN_EDITOR_HEIGHT, spare)),
		);
	}, []);

	useEffect(() => {
		const shell = shellRef.current;
		if (shell === null) return;
		const observer = new ResizeObserver(measure);
		observer.observe(shell);
		return () => observer.disconnect();
	}, [measure]);

	const editorTrack = Math.min(split.value, editorMax);

	useEffect(() => {
		const seed = search.sql;
		if (seed === undefined) return;
		setSql(seed);
		void navigate({ search: { sql: undefined }, replace: true });
	}, [search.sql, setSql, navigate]);

	useEffect(() => {
		writeStored(
			window.localStorage,
			splitSlot(split.scope),
			String(split.value),
		);
	}, [split.scope, split.value]);

	const runMutate = runner.mutate;
	const cancelMutate = canceller.mutate;

	const pendingRef = useRef(false);
	useEffect(() => {
		if (!runner.isPending) pendingRef.current = false;
	}, [runner.isPending]);

	const focusEditor = useCallback((): void => {
		editorFocusTarget()?.focus();
	}, [editorFocusTarget]);

	const resetCancel = canceller.reset;

	const run = useCallback(
		(text: string, confirmationToken?: string): void => {
			if (pendingRef.current) return;
			const trimmed = text.trim();
			if (trimmed === "") {
				focusEditor();
				setNotice(EMPTY_RUN_NOTICE);
				return;
			}
			pendingRef.current = true;
			resetCancel();
			const runId = crypto.randomUUID();
			runIdRef.current = runId;
			runMutate(
				confirmationToken === undefined
					? { sql: trimmed, runId }
					: { sql: trimmed, runId, confirmationToken },
			);
		},
		[runMutate, resetCancel, focusEditor],
	);

	const cancelPending = canceller.isPending;
	const cancel = useCallback((): void => {
		if (runIdRef.current === "" || cancelPending) return;
		cancelMutate(runIdRef.current);
	}, [cancelMutate, cancelPending]);

	const shareTarget = shareableSearch(sql).sql;
	const shareLink = (): string => {
		if (shareTarget === undefined) return sql;
		const url = new URL(window.location.href);
		url.search = new URLSearchParams({ sql: shareTarget }).toString();
		return url.toString();
	};
	const sqlEmpty = sql.trim() === "";
	const linkable = sqlEmpty || shareTarget !== undefined;
	const canceling = canceller.isPending || canceller.data?.cancelled === true;
	if (notice !== "" && !sqlEmpty) setNotice("");

	useEffect(() => {
		if (notice === "") return;
		const timer = window.setTimeout(() => setNotice(""), NOTICE_MS);
		return () => window.clearTimeout(timer);
	}, [notice]);

	const showPending = useDeferredPending(runner.isPending);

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

	const [confirming, setConfirming] = useState<ConfirmingWrite | null>(null);
	const rejection = runner.error;
	const runVariables = runner.variables;
	useEffect(() => {
		if (rejection === null || runVariables === undefined) return;
		const preview = sheetPreview(rejection);
		if (preview !== null) {
			setConfirming({ sql: runVariables.sql, preview });
			return;
		}
		if (
			rejection instanceof DatabaseLaneError &&
			(rejection.code === "schema_drift" ||
				rejection.code === "confirmation_expired")
		) {
			setConfirming(null);
		}
	}, [rejection, runVariables]);

	const confirmWrite = useCallback(() => {
		if (confirming === null) return;
		const { sql, preview } = confirming;
		setConfirming(null);
		run(sql, preview.token);
	}, [confirming, run]);

	const dismissWrite = useCallback(() => {
		setConfirming(null);
	}, []);

	const error = useMemo(() => {
		if (confirming !== null || sheetPreview(runner.error) !== null) return null;
		return consoleRunError(runner.error);
	}, [confirming, runner.error]);

	return (
		<div
			className="sql-console"
			ref={shellRef}
			style={{ gridTemplateRows: `auto ${editorTrack}px auto 1fr` }}
		>
			<header className="sql-console__bar" ref={barRef}>
				<div className="sql-console__action">
					{showPending ? (
						<Button
							size="sm"
							variant="outline"
							onClick={cancel}
							aria-busy="true"
							title="Stop this run · Esc"
						>
							<LoaderCircle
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
						>
							<Play size={14} aria-hidden="true" data-icon="inline-start" />
							Run
						</Button>
					)}
				</div>
				<ConsolePickers sql={sql} onLoad={setSql} runner={runner} />
				<CopyButton
					size="sm"
					value={shareLink}
					subject={linkable ? "query link" : "SQL"}
					title={
						linkable
							? undefined
							: "Too long to share as a link · copies the SQL"
					}
					onClick={(event) => {
						if (!sqlEmpty) return;
						event.preventDefault();
						focusEditor();
						setNotice(EMPTY_LINK_NOTICE);
					}}
				>
					{linkable ? "Copy link" : "Copy SQL"}
				</CopyButton>
				{showPending && canceller.error !== null ? (
					<span
						className="sql-console__notice sql-console__notice--error"
						role="alert"
					>
						Couldn't cancel the query. Press Esc or Cancel to try again.
					</span>
				) : (
					<span className="sql-console__notice">
						{showPending ? (
							<span className="sql-console__elapsed" aria-hidden="true">
								{canceling ? "Canceling…" : "Running…"}{" "}
								{elapsedLabel(elapsedMs)}
							</span>
						) : (
							notice
						)}
					</span>
				)}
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

			<WriteConfirmSheet
				confirming={confirming}
				onConfirm={confirmWrite}
				onDismiss={dismissWrite}
				returnFocus={editorFocusTarget}
			/>
		</div>
	);
};
