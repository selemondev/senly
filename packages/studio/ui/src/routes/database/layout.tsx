import { Button } from "@senly/ui/button";
import { Input } from "@senly/ui/input";
import { Kbd } from "@senly/ui/kbd";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@senly/ui/sheet";
import { Skeleton } from "@senly/ui/skeleton";
import { useHotkey } from "@tanstack/react-hotkeys";
import {
	Link,
	Outlet,
	useLocation,
	useNavigate,
	useSearch,
} from "@tanstack/react-router";
import { ListFilter, RefreshCw, Table2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";

import type { TableMeta } from "../../../../src/lanes/database/contract";
import { useSchemaSnapshot } from "../../lib/queries";
import { useDatabaseClient } from "./client";

import "./database.css";
import { DatabaseErrorPanel } from "./errors";
import { LeftPanelContext } from "./panel";
import { initialTableSearch } from "./search";

/**
 * Drizzle's sidebar counts: `2.15K`, `830`, `8`. Two fraction digits are what
 * keeps `2.15K` from collapsing to `2.2K`; the exact estimate stays in the
 * row's `title`, since this number is a planner estimate either way.
 */
const ROW_COUNT = new Intl.NumberFormat(undefined, {
	notation: "compact",
	maximumFractionDigits: 2,
});

const EXACT_COUNT = new Intl.NumberFormat();

const DATABASE_PREFIX = "/database/";

/** Below this the grid is unusable, so the page scrolls instead. */
const MIN_SHELL_HEIGHT = 360;

/**
 * Below this shell width (40rem, the app's two-column breakpoint) a 14rem
 * rail would leave the grid a sliver, so the table list leaves the grid and
 * opens as a sheet instead. It is the shell that is measured, not the
 * window: the app's own nav rail decides how much of the window we get.
 */
const COMPACT_SHELL_WIDTH = 640;

/** Which half of the table list the sidebar shows. */
type Scope = "all" | "senly" | "host";

const SCOPES: { value: Scope; label: string }[] = [
	{ value: "all", label: "All tables" },
	{ value: "senly", label: "Senly tables" },
	{ value: "host", label: "Application tables" },
];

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
			title={table.name}
		>
			<Table2 size={13} aria-hidden="true" className="db-tables__icon" />
			<span className="db-tables__name" translate="no">
				{table.name}
			</span>
			<span
				className="db-tables__count"
				title={
					table.approximateRowCount === null
						? "The planner has no estimate yet"
						: `~${EXACT_COUNT.format(table.approximateRowCount)} rows (estimate)`
				}
			>
				{table.approximateRowCount === null
					? "—"
					: ROW_COUNT.format(table.approximateRowCount)}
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
 * toolbar's pagination on screen at any window size.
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

/** Whether the shell is too narrow to keep the table list beside the body. */
const useCompact = (target: RefObject<HTMLDivElement | null>): boolean => {
	const [compact, setCompact] = useState(false);

	// Layout effect: the first paint must already be the right layout, or a
	// phone would flash the rail before folding it.
	useLayoutEffect(() => {
		const element = target.current;
		if (element === null) return;
		const sync = (): void => {
			setCompact(element.clientWidth < COMPACT_SHELL_WIDTH);
		};
		sync();
		const observer = new ResizeObserver(sync);
		observer.observe(element);
		return () => observer.disconnect();
	}, [target]);

	return compact;
};

export const DatabaseLayout = (): ReactElement => {
	const client = useDatabaseClient();
	const snapshot = useSchemaSnapshot(client);
	const location = useLocation();
	const navigate = useNavigate();
	// Loose read: the layout renders above both the index route (no search
	// schema at all) and the table route (which owns `schema`).
	const urlSchema = useSearch({ strict: false }).schema;
	const [needle, setNeedle] = useState("");
	const [scope, setScope] = useState<Scope>("all");
	const [pickedSchema, setPickedSchema] = useState<string | null>(null);
	const [collapsed, setCollapsed] = useState(false);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const searchRef = useRef<HTMLInputElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const editableFocused = useEditableFocus();
	const compact = useCompact(shellRef);

	useMeasuredHeight(shellRef);

	useHotkey(
		{ key: "/" },
		() => {
			// A folded list has nothing to focus, so `/` unfolds it first. The
			// sheet moves focus to the search field itself once it has opened.
			if (compact) {
				setDrawerOpen(true);
				return;
			}
			setCollapsed(false);
			searchRef.current?.focus();
		},
		{ enabled: !editableFocused },
	);

	// Picking a table is what the sheet was opened for, so arriving anywhere
	// new puts it away and hands the body back.
	useEffect(() => {
		setDrawerOpen(false);
	}, [location.pathname]);

	const activeTable = location.pathname.startsWith(DATABASE_PREFIX)
		? decodeURIComponent(location.pathname.slice(DATABASE_PREFIX.length))
		: null;

	const tables = snapshot.data?.tables ?? [];
	const schemas = useMemo(() => {
		const seen: Record<string, true> = {};
		for (const table of tables) seen[table.schema] = true;
		return Object.keys(seen).sort((a, b) => a.localeCompare(b));
	}, [tables]);

	// The URL wins whenever it carries one: a shared link to a table in
	// another schema selects that schema on arrival.
	const schema = urlSchema ?? pickedSchema ?? schemas[0] ?? "public";

	const groups = useMemo(() => {
		const term = needle.trim().toLowerCase();
		const senly: TableMeta[] = [];
		const host: TableMeta[] = [];
		let inSchema = 0;
		for (const table of tables) {
			if (table.schema !== schema) continue;
			inSchema++;
			if (term !== "" && !table.name.toLowerCase().includes(term)) continue;
			if (scope === "senly" && !table.senlyOwned) continue;
			if (scope === "host" && table.senlyOwned) continue;
			(table.senlyOwned ? senly : host).push(table);
		}
		senly.sort((a, b) => a.name.localeCompare(b.name));
		host.sort((a, b) => a.name.localeCompare(b.name));
		return { senly, host, total: inSchema };
	}, [tables, needle, scope, schema]);

	const matched = groups.senly.length + groups.host.length;

	const chooseSchema = (next: string): void => {
		setPickedSchema(next);
		if (activeTable === null) return;
		// The open table only survives the switch if the new schema has a
		// table by that name; otherwise the index page is the honest landing.
		const moved = tables.some(
			(table) => table.schema === next && table.name === activeTable,
		);
		void navigate(
			moved
				? {
						to: "/database/$table",
						params: { table: activeTable },
						search: initialTableSearch(next),
						replace: true,
					}
				: { to: "/database", replace: true },
		);
	};

	// The list itself is the same in both homes: the rail beside the body, and
	// the sheet a narrow shell opens it in.
	const tableList = (
		<>
			<div className="db-tables__schema">
				<span className="db-tables__schema-label">schema:</span>
				<Select
					value={schema}
					onValueChange={(next: unknown) => chooseSchema(String(next))}
				>
					<SelectTrigger
						className="db-tables__schema-trigger"
						aria-label="Schema"
					>
						<SelectValue>{(selected: unknown) => String(selected)}</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{(schemas.length === 0 ? [schema] : schemas).map((name) => (
							<SelectItem key={name} value={name}>
								{name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			<div className="db-tables__head">
				<Input
					ref={searchRef}
					value={needle}
					onChange={(event) => setNeedle(event.target.value)}
					placeholder="Search tables"
					aria-label="Search tables"
					className="db-tables__search"
					spellCheck={false}
				/>
				<Kbd className="db-tables__kbd">/</Kbd>
				<Popover>
					<PopoverTrigger
						render={
							<Button
								variant={scope === "all" ? "ghost" : "secondary"}
								size="icon-sm"
								className="db-tables__action"
								title="Filter tables"
								aria-label="Filter tables"
							/>
						}
					>
						<ListFilter aria-hidden="true" />
					</PopoverTrigger>
					<PopoverContent align="end" className="db-tables__popover">
						<PopoverTitle>Show</PopoverTitle>
						{SCOPES.map((item) => (
							<Button
								key={item.value}
								variant={scope === item.value ? "secondary" : "ghost"}
								size="sm"
								className="db-tables__scope"
								onClick={() => setScope(item.value)}
							>
								{item.label}
							</Button>
						))}
					</PopoverContent>
				</Popover>
				<Button
					variant="ghost"
					size="icon-sm"
					className="db-tables__action"
					title="Refresh schema"
					aria-label="Refresh schema"
					disabled={snapshot.isFetching}
					onClick={() => {
						void snapshot.refetch();
					}}
				>
					<RefreshCw aria-hidden="true" />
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
							? `No tables in ${schema}.`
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
		</>
	);

	return (
		<LeftPanelContext.Provider
			value={
				compact
					? {
							collapsed: !drawerOpen,
							toggle: () => setDrawerOpen((previous) => !previous),
						}
					: {
							collapsed,
							toggle: () => setCollapsed((previous) => !previous),
						}
			}
		>
			<div
				className="db-shell"
				ref={shellRef}
				data-collapsed={compact || collapsed}
			>
				{compact ? (
					<Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
						<SheetContent
							side="left"
							className="db-tables-sheet"
							initialFocus={searchRef}
						>
							<SheetHeader>
								<SheetTitle>Database tables</SheetTitle>
							</SheetHeader>
							<div className="db-tables db-tables--sheet">{tableList}</div>
						</SheetContent>
					</Sheet>
				) : (
					<aside
						className="db-tables"
						aria-label="Database tables"
						hidden={collapsed}
					>
						{tableList}
					</aside>
				)}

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
		</LeftPanelContext.Provider>
	);
};
