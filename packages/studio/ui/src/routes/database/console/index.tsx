import { Button } from "@senly/ui/react/button";
import { CopyButton } from "@senly/ui/react/copy-button";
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

import {
	useCancelQuery,
	useRunQuery,
	useSchemaSnapshot,
} from "../../../lib/queries";
import { useConnection } from "../../../shell/connection";
import { useDatabaseClient } from "../client";
import { consoleRunError } from "../errors";
import { WriteConfirmSheet } from "./confirm";
import { consoleScopeKey, seedScoped, useSqlDraft } from "./draft";
import type { Scoped } from "./draft";
import { ConsolePickers } from "./pickers";
import { QueryResults } from "./results";
import { shareableSearch } from "./search";
import { readStored, writeStored } from "./storage";
import { useConsoleRun } from "./use-console-run";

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

	const focusEditor = useCallback((): void => {
		editorFocusTarget()?.focus();
	}, [editorFocusTarget]);

	const consoleRun = useConsoleRun({
		runner,
		canceller,
		onBlank: () => {
			focusEditor();
			setNotice(EMPTY_RUN_NOTICE);
		},
	});
	const { run, cancel, canCancel, running, pendingShown, startedAt } =
		consoleRun;

	const shareTarget = shareableSearch(sql).sql;
	const shareLink = (): string => {
		if (shareTarget === undefined) return sql;
		const url = new URL(window.location.href);
		url.search = new URLSearchParams({ sql: shareTarget }).toString();
		return url.toString();
	};
	const sqlEmpty = sql.trim() === "";
	const linkable = sqlEmpty || shareTarget !== undefined;

	if (notice !== "" && !sqlEmpty) setNotice("");

	useEffect(() => {
		if (notice === "") return;
		const timer = window.setTimeout(() => setNotice(""), NOTICE_MS);
		return () => window.clearTimeout(timer);
	}, [notice]);

	const [elapsedMs, setElapsedMs] = useState(0);
	useEffect(() => {
		if (!running) return;
		setElapsedMs(Date.now() - startedAt);
		const timer = window.setInterval(
			() => setElapsedMs(Date.now() - startedAt),
			ELAPSED_TICK_MS,
		);
		return () => window.clearInterval(timer);
	}, [running, startedAt]);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (document.querySelector(OVERLAY_SELECTOR) !== null) return;
			if (!canCancel()) return;
			event.preventDefault();
			cancel();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [canCancel, cancel]);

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

	const runError = consoleRun.error;
	const error = useMemo(() => consoleRunError(runError), [runError]);

	return (
		<div
			className="sql-console"
			ref={shellRef}
			style={{ gridTemplateRows: `auto ${editorTrack}px auto 1fr` }}
		>
			<header className="sql-console__bar" ref={barRef}>
				<div className="sql-console__action">
					{pendingShown ? (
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
							<Play aria-hidden="true" data-icon="inline-start" />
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
				{pendingShown && consoleRun.cancelFailed ? (
					<span
						className="sql-console__notice sql-console__notice--error"
						role="alert"
					>
						Couldn't cancel the query. Press Esc or Cancel to try again.
					</span>
				) : (
					<span className="sql-console__notice">
						{pendingShown ? (
							<span className="sql-console__elapsed" aria-hidden="true">
								{consoleRun.canceling ? "Canceling…" : "Running…"}{" "}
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
						key={snapshot.data?.dialect ?? "postgres"}
						value={sql}
						schema={snapshot.data ?? null}
						disabled={running}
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
					running={pendingShown}
					announcement={notice}
				/>
			</section>

			<WriteConfirmSheet
				confirming={consoleRun.confirming}
				onConfirm={consoleRun.confirm}
				onDismiss={consoleRun.dismiss}
				returnFocus={editorFocusTarget}
			/>
		</div>
	);
};
