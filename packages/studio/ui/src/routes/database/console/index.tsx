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
import { Kbd } from "@senly/ui/kbd";
import { getRouteApi } from "@tanstack/react-router";
import { Link2, Play, Square } from "lucide-react";
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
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
import { consoleScopeKey, useSqlDraft } from "./draft";
import { ConsolePickers } from "./pickers";
import { QueryResults } from "./results";
import { shareableSearch } from "./search";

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

/** How long the toolbar's copy-link confirmation stays up. */
const NOTICE_MS = 4_000;

const splitSlot = (scope: string): string =>
	`senly-studio.console.split.${scope}`;

const clampHeight = (value: number): number =>
	Math.min(MAX_EDITOR_HEIGHT, Math.max(MIN_EDITOR_HEIGHT, Math.round(value)));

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
	const [editorHeight, setEditorHeight] = useState(() => {
		const stored = Number.parseInt(
			window.localStorage.getItem(splitSlot(scope)) ?? "",
			10,
		);
		return Number.isNaN(stored) ? DEFAULT_EDITOR_HEIGHT : clampHeight(stored);
	});
	const shellRef = useRef<HTMLDivElement>(null);

	// A shared link is a seed, not state: adopt it, then strip it, so the
	// next reload shows what the reader has since typed.
	useEffect(() => {
		const seed = search.sql;
		if (seed === undefined) return;
		setSql(seed);
		void navigate({ search: { sql: undefined }, replace: true });
	}, [search.sql, setSql, navigate]);

	useEffect(() => {
		window.localStorage.setItem(splitSlot(scope), String(editorHeight));
	}, [editorHeight, scope]);

	// `runner.mutate` rather than `runner`: the hook returns a fresh result
	// object every render, so depending on it would rebuild these callbacks
	// on every keystroke and make the editor reassign its handler ref each
	// time. `mutate` is stable for the mutation's life.
	const runMutate = runner.mutate;
	const cancelMutate = canceller.mutate;

	const run = useCallback(
		(text: string): void => {
			const trimmed = text.trim();
			if (trimmed === "") return;
			const runId = crypto.randomUUID();
			runIdRef.current = runId;
			// No timeout or row limit is sent: the lane's defaults are the
			// policy, and a knob here would be a second one.
			runMutate({ sql: trimmed, runId });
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

	const startDrag = useCallback((event: ReactPointerEvent): void => {
		const shell = shellRef.current;
		if (shell === null) return;
		event.preventDefault();
		const top = shell.getBoundingClientRect().top;
		const onMove = (moved: PointerEvent): void => {
			setEditorHeight(clampHeight(moved.clientY - top));
		};
		const onUp = (): void => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	}, []);

	const error = runner.error instanceof DatabaseLaneError ? runner.error : null;

	return (
		<div
			className="sql-console"
			ref={shellRef}
			// The row height is written inline rather than through a custom
			// property: `CSSProperties` has no room for one without an `as`,
			// and the grid template is the thing that actually changes.
			style={{ gridTemplateRows: `auto ${editorHeight}px auto 1fr` }}
		>
			<header className="sql-console__bar">
				<Button
					size="sm"
					onClick={() => run(sql)}
					// `handshake.readOnly` deliberately gates nothing here. The
					// console only reads, and it reads inside the lane's
					// `begin read only` transaction, so a read-only connector is
					// exactly where it is most useful. Do not copy the
					// `disabled={handshake.readOnly}` pattern from the customers
					// pages onto this button.
					disabled={runner.isPending || sql.trim() === ""}
				>
					<Play size={14} aria-hidden="true" />
					Run
					<Kbd>Mod+Enter</Kbd>
				</Button>
				<Button
					size="sm"
					variant="outline"
					onClick={cancel}
					disabled={!runner.isPending}
				>
					<Square size={14} aria-hidden="true" />
					Cancel
				</Button>
				<ConsolePickers sql={sql} onLoad={setSql} runner={runner} />
				<Button
					size="sm"
					variant="ghost"
					onClick={share}
					disabled={sql.trim() === ""}
				>
					<Link2 size={14} aria-hidden="true" />
					Copy link
				</Button>
				<span className="sql-console__notice" role="status">
					{notice}
				</span>
			</header>

			<section className="sql-console__editor">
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
				role="separator"
				aria-orientation="horizontal"
				aria-label="Resize the editor"
				aria-valuenow={editorHeight}
				aria-valuemin={MIN_EDITOR_HEIGHT}
				aria-valuemax={MAX_EDITOR_HEIGHT}
				tabIndex={0}
				onPointerDown={startDrag}
				onKeyDown={(event) => {
					// A mouse-only divider in a keyboard-first app is a bug.
					if (event.key === "ArrowUp") {
						event.preventDefault();
						setEditorHeight((height) => clampHeight(height - DRAG_STEP));
					} else if (event.key === "ArrowDown") {
						event.preventDefault();
						setEditorHeight((height) => clampHeight(height + DRAG_STEP));
					}
				}}
			/>

			<section className="sql-console__results">
				<QueryResults
					result={runner.data ?? null}
					error={error}
					running={runner.isPending}
					onCancel={cancel}
				/>
			</section>
		</div>
	);
};
