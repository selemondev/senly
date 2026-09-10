import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Input } from "@senly/ui/input";
import { Kbd } from "@senly/ui/kbd";
import { Skeleton } from "@senly/ui/skeleton";
import { useHotkey } from "@tanstack/react-hotkeys";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";

import type { TableMeta } from "../../../../src/lanes/database/contract";
import { useSchemaSnapshot } from "../../lib/queries";
import { useDatabaseClient } from "./client";

import "./database.css";
import { DatabaseErrorPanel } from "./errors";
import { initialTableSearch } from "./search";

const COMPACT_COUNT = new Intl.NumberFormat(undefined, {
	notation: "compact",
	maximumFractionDigits: 1,
});

const DATABASE_PREFIX = "/database/";

/** Below this the grid is unusable, so the page scrolls instead. */
const MIN_SHELL_HEIGHT = 360;

/**
 * `/` is a bare key, so it has to stand down while the user is typing —
 * otherwise the provider's global `preventDefault` would eat the character
 * instead of inserting it. A disabled registration never preventDefaults, so
 * tracking editable focus is enough.
 */
const useEditableFocus = (): boolean => {
	const [editable, setEditable] = useState(false);

	useEffect(() => {
		const sync = (): void => {
			const active = document.activeElement;
			const tag = active === null ? "" : active.tagName;
			setEditable(
				tag === "INPUT" ||
					tag === "TEXTAREA" ||
					tag === "SELECT" ||
					(active instanceof HTMLElement && active.isContentEditable),
			);
		};
		sync();
		document.addEventListener("focusin", sync);
		document.addEventListener("focusout", sync);
		return () => {
			document.removeEventListener("focusin", sync);
			document.removeEventListener("focusout", sync);
		};
	}, []);

	return editable;
};

const TableRow = ({
	table,
	active,
}: {
	table: TableMeta;
	active: boolean;
}): ReactElement => (
	<li>
		<Link
			to="/database/$table"
			params={{ table: table.name }}
			search={initialTableSearch(table.schema)}
			replace
			className="db-tables__item"
			data-active={active}
		>
			<span className="db-tables__name">{table.name}</span>
			{table.senlyOwned ? (
				<Badge variant="secondary" className="db-tables__badge">
					senly
				</Badge>
			) : null}
			<span className="db-tables__count">
				{table.approximateRowCount === null
					? "—"
					: `~${COMPACT_COUNT.format(table.approximateRowCount)}`}
			</span>
		</Link>
	</li>
);

/**
 * The explorer needs a definite height: the grid scrolls inside it and only
 * virtualises rows when its scroller is bounded. A percentage cannot supply
 * one — the shell above sizes itself with `min-height`, so the box we would
 * resolve against is the one our own rows just grew. Measuring the distance
 * from our top edge to the bottom of the viewport does, and it keeps the
 * pagination footer on screen at any window size.
 */
const useMeasuredHeight = (target: RefObject<HTMLDivElement | null>): void => {
	useEffect(() => {
		const element = target.current;
		if (element === null) return;

		let applied = 0;
		const sync = (): void => {
			const parent = element.parentElement;
			const gap =
				parent === null
					? 0
					: Number.parseFloat(getComputedStyle(parent).paddingBottom);
			const height = Math.max(
				MIN_SHELL_HEIGHT,
				window.innerHeight - element.getBoundingClientRect().top - gap,
			);
			// The observer watches a box this write can resize, so ignoring
			// sub-pixel deltas is what stops the loop.
			if (Math.abs(height - applied) < 1) return;
			applied = height;
			element.style.setProperty("--db-shell-height", `${height}px`);
		};

		sync();
		// Chrome above the explorer can appear at runtime (the environment
		// banner), which no resize event announces.
		const observer = new ResizeObserver(sync);
		observer.observe(document.body);
		window.addEventListener("resize", sync);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", sync);
		};
	}, [target]);
};

export const DatabaseLayout = (): ReactElement => {
	const client = useDatabaseClient();
	const snapshot = useSchemaSnapshot(client);
	const location = useLocation();
	const [needle, setNeedle] = useState("");
	const searchRef = useRef<HTMLInputElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const editableFocused = useEditableFocus();

	useMeasuredHeight(shellRef);

	useHotkey({ key: "/" }, () => searchRef.current?.focus(), {
		enabled: !editableFocused,
	});

	const activeTable = location.pathname.startsWith(DATABASE_PREFIX)
		? decodeURIComponent(location.pathname.slice(DATABASE_PREFIX.length))
		: null;

	const groups = useMemo(() => {
		const tables = snapshot.data?.tables ?? [];
		const term = needle.trim().toLowerCase();
		const senly: TableMeta[] = [];
		const host: TableMeta[] = [];
		for (const table of tables) {
			if (term !== "" && !table.name.toLowerCase().includes(term)) continue;
			(table.senlyOwned ? senly : host).push(table);
		}
		senly.sort((a, b) => a.name.localeCompare(b.name));
		host.sort((a, b) => a.name.localeCompare(b.name));
		return { senly, host, total: tables.length };
	}, [snapshot.data, needle]);

	const matched = groups.senly.length + groups.host.length;

	return (
		<div className="db-shell" ref={shellRef}>
			<aside className="db-tables" aria-label="Database tables">
				<div className="db-tables__head">
					<Input
						ref={searchRef}
						value={needle}
						onChange={(event) => setNeedle(event.target.value)}
						placeholder="Filter tables"
						aria-label="Filter tables"
						className="db-tables__search"
						spellCheck={false}
					/>
					<Kbd className="db-tables__kbd">/</Kbd>
					<Button
						variant="ghost"
						size="icon-sm"
						title="Refresh schema"
						aria-label="Refresh schema"
						disabled={snapshot.isFetching}
						onClick={() => {
							void snapshot.refetch();
						}}
					>
						<RefreshCw size={14} aria-hidden="true" />
					</Button>
				</div>

				<div className="db-tables__scroll">
					{snapshot.isPending ? (
						<ul className="db-tables__list">
							{[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
								<li key={row} className="db-tables__skeleton">
									<Skeleton className="db-tables__skeleton-bar" />
								</li>
							))}
						</ul>
					) : matched === 0 ? (
						<p className="db-tables__empty">
							{groups.total === 0
								? "The snapshot has no tables."
								: `No table matches “${needle}”.`}
						</p>
					) : (
						<>
							{groups.senly.length === 0 ? null : (
								<section className="db-tables__group">
									<h2 className="db-tables__group-label">Senly</h2>
									<ul className="db-tables__list">
										{groups.senly.map((table) => (
											<TableRow
												key={`${table.schema}.${table.name}`}
												table={table}
												active={table.name === activeTable}
											/>
										))}
									</ul>
								</section>
							)}
							{groups.host.length === 0 ? null : (
								<section className="db-tables__group">
									<h2 className="db-tables__group-label">Application</h2>
									<ul className="db-tables__list">
										{groups.host.map((table) => (
											<TableRow
												key={`${table.schema}.${table.name}`}
												table={table}
												active={table.name === activeTable}
											/>
										))}
									</ul>
								</section>
							)}
						</>
					)}
				</div>
			</aside>

			<div className="db-shell__body">
				{snapshot.error === null ? (
					<Outlet />
				) : (
					<DatabaseErrorPanel
						error={snapshot.error}
						onRetry={() => {
							void snapshot.refetch();
						}}
					/>
				)}
			</div>
		</div>
	);
};
