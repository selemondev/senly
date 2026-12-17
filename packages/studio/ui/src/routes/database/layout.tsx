import { Button } from "@senly/ui/react/button";
import { Input } from "@senly/ui/react/input";
import { Kbd } from "@senly/ui/react/kbd";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/react/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import {
	Sheet,
	SheetContent,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/react/sheet";
import { Skeleton } from "@senly/ui/react/skeleton";
import {
	Link,
	Outlet,
	useLocation,
	useMatch,
	useNavigate,
	useSearch,
} from "@tanstack/react-router";
import { ListFilter, RefreshCw, Table2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";

import type { TableMeta } from "../../../../src/lanes/database/contract";
import {
	TABLE_LIST_COLLAPSED_KEY,
	usePersistedFlag,
} from "../../lib/persisted-flag";
import { useSchemaSnapshot } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useDatabaseClient } from "./client";

import "./database.css";
import { DatabaseErrorPanel } from "./errors";
import { LeftPanelContext } from "./panel";
import { diagramTable, schemaNames } from "./relationships";
import { initialTableSearch } from "./search";

const ROW_COUNT = new Intl.NumberFormat(undefined, {
	notation: "compact",
	maximumFractionDigits: 2,
});

const EXACT_COUNT = new Intl.NumberFormat();

const DATABASE_PREFIX = "/database/";

const MIN_SHELL_HEIGHT = 360;

const COMPACT_SHELL_WIDTH = 880;

type Scope = "all" | "senly" | "host";

const SCOPES: { value: Scope; label: string }[] = [
	{ value: "all", label: "All tables" },
	{ value: "senly", label: "Senly tables" },
	{ value: "host", label: "Application tables" },
];

const TableRow = ({
	table,
	diagram,
	active,
}: {
	table: TableMeta;
	diagram: "/database/schema/canvas" | "/database/schema/map" | null;
	active: boolean;
}): ReactElement => (
	<li>
		<Link
			{...(diagram
				? {
						to: diagram,
						search: { schema: table.schema, focus: table.name },
					}
				: {
						to: "/database/$table" as const,
						params: { table: table.name },
						search: initialTableSearch(table.schema),
						replace: true,
					})}
			className="db-tables__item"
			data-active={active}
			aria-current={active ? "page" : undefined}
			title={table.name}
		>
			<Table2 size={16} aria-hidden="true" className="db-tables__icon" />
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
			if (Math.abs(height - applied) < 1) return;
			applied = height;
			element.style.setProperty("--db-shell-height", `${height}px`);
		};

		sync();
		const observer = new ResizeObserver(sync);
		observer.observe(document.body);
		window.addEventListener("resize", sync);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", sync);
		};
	}, [target]);
};

const useCompact = (target: RefObject<HTMLDivElement | null>): boolean => {
	const [compact, setCompact] = useState(false);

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
	const { refresh, refreshing } = useRefresh(snapshot.refetch);
	const location = useLocation();
	const navigate = useNavigate();
	const { schema: urlSchema, focus } = useSearch({ strict: false });
	const canvas = useMatch({
		from: "/database/schema/canvas",
		shouldThrow: false,
	});
	const map = useMatch({ from: "/database/schema/map", shouldThrow: false });
	const diagram = canvas?.routeId ?? map?.routeId ?? null;
	const [needle, setNeedle] = useState("");
	const [scope, setScope] = useState<Scope>("all");
	const [pickedSchema, setPickedSchema] = useState<string | null>(null);
	const [collapsed, setCollapsed] = usePersistedFlag(
		TABLE_LIST_COLLAPSED_KEY,
		false,
	);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const searchRef = useRef<HTMLInputElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const compact = useCompact(shellRef);

	useMeasuredHeight(shellRef);

	const actions = useMemo<StudioAction[]>(
		() => [
			{
				id: "database.search",
				label: "Search tables",
				group: "This page",
				hotkey: { key: "/" },
				keywords: ["find", "filter", "table"],
				run: () => {
					if (compact) {
						setDrawerOpen(true);
						return;
					}
					setCollapsed(false);
					searchRef.current?.focus();
				},
			},
		],
		[compact],
	);
	useRegisterActions(actions);

	useEffect(() => {
		setDrawerOpen(false);
	}, [location.pathname, focus, urlSchema]);

	const tables = snapshot.data?.tables ?? [];
	const schemas = useMemo(() => schemaNames(tables), [tables]);
	const schema =
		urlSchema ?? (diagram ? null : pickedSchema) ?? schemas[0] ?? "public";

	const activeTable = diagram
		? (diagramTable(tables, schema, focus)?.name ?? null)
		: location.pathname.startsWith(DATABASE_PREFIX)
			? decodeURIComponent(location.pathname.slice(DATABASE_PREFIX.length))
			: null;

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
		if (diagram) {
			void navigate({ to: diagram, search: { schema: next } });
			return;
		}
		setPickedSchema(next);
		if (activeTable === null) return;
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

	const tableList = (
		<>
			<div className="db-tables__schema">
				<span className="db-tables__schema-label">Schema</span>
				<Select
					value={schema}
					onValueChange={(next: string | null) => chooseSchema(String(next))}
				>
					<SelectTrigger
						className="db-tables__schema-trigger"
						aria-label="Schema"
					>
						<SelectValue>
							{(selected: string | null) => String(selected)}
						</SelectValue>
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
				<Kbd className="db-tables__kbd studio-shortcut">/</Kbd>
				<Popover>
					<PopoverTrigger
						render={
							<Button
								variant="outline"
								data-selected={scope !== "all"}
								size="icon-sm"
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
								variant="outline"
								aria-pressed={scope === item.value}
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
					title="Refresh schema"
					aria-label="Refresh schema"
					pending={refreshing}
					onClick={refresh}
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
											diagram={diagram}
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
											diagram={diagram}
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
