/**
 * The explorer's single toolbar row: view tabs and query controls on the left,
 * the lane's own numbers on the right. Nothing here holds view state that a
 * link should carry — the tabs, sort and filters all round-trip through the
 * URL, and only column visibility is component-local (it changes nothing the
 * lane would have to re-run).
 */
import { Button } from "@senly/ui/button";
import { Checkbox } from "@senly/ui/checkbox";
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
import {
	ArrowDown,
	ArrowUp,
	ArrowUpDown,
	ChevronLeft,
	ChevronRight,
	Columns3,
	PanelLeft,
	PanelLeftClose,
	RefreshCw,
	Sigma,
} from "lucide-react";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useContext, useState } from "react";
import type { ReactElement } from "react";

import type {
	ColumnMeta,
	RowFilter,
} from "../../../../src/lanes/database/contract";
import type { DataGridSort } from "../../components/data-grid";
import { FilterPopover } from "./filter-bar";
import { LeftPanelContext } from "./panel";
import { PAGE_SIZES } from "./search";
import type { TableView } from "./search";

const COUNT = new Intl.NumberFormat();

const VIEWS: { value: TableView; label: string }[] = [
	{ value: "data", label: "Data" },
	{ value: "structure", label: "Structure" },
];

/**
 * The tabs are the only writer of `view`, so the key belongs to the control
 * itself rather than to a whole-search patch. `history: "replace"` keeps
 * face switching out of the back stack the way the tab links' `replace`
 * did, and `clearOnDefault` drops the key on the way out — the route's
 * schema puts its own default straight back when it re-validates, so the
 * URL still spells `view=data` exactly as it did before.
 */
const viewParser = parseAsStringLiteral(["data", "structure"] as const)
	.withDefault("data")
	.withOptions({ history: "replace", clearOnDefault: true });

export type ExplorerToolbarProps = {
	/**
	 * The face on screen, read from the route's validated search — the tabs
	 * write it back themselves, so the toolbar never has to carry the rest of
	 * the search around just to flip one key.
	 */
	view: TableView;
	/** Every column of the table, in order — the sort and columns pickers. */
	columns: string[];
	/** Column metadata the filter form needs; empty while the schema loads. */
	filterColumns: ColumnMeta[];
	filters: RowFilter[];
	onFiltersChange: (next: RowFilter[]) => void;
	sort: DataGridSort | null;
	onSortChange: (next: DataGridSort | null) => void;
	/** Columns the user folded away; absent keys are visible. */
	hidden: Record<string, true>;
	onHiddenChange: (next: Record<string, true>) => void;
	/** `RowsPage.tookMs` for the page on screen. */
	tookMs: number | null;
	limit: number;
	onLimitChange: (next: number) => void;
	/** 1-based, and equal to 0 when the page is empty. */
	rangeStart: number;
	rangeEnd: number;
	/** The exact total, once someone has asked for it. */
	total: number | null;
	counting: boolean;
	onCount: () => void;
	canPrevious: boolean;
	canNext: boolean;
	onPrevious: () => void;
	onNext: () => void;
	isFetching: boolean;
	onRefresh: () => void;
};

const SortPopover = ({
	columns,
	sort,
	onSortChange,
}: Pick<
	ExplorerToolbarProps,
	"columns" | "sort" | "onSortChange"
>): ReactElement => {
	// Derived, never seeded: the picker mounts before the schema resolves, so
	// a column captured at mount time would pin an empty string forever.
	const [draft, setDraft] = useState<string | null>(null);
	const column = sort?.column ?? draft ?? columns[0] ?? "";
	const direction = sort?.direction ?? "asc";

	return (
		<Popover>
			<PopoverTrigger
				render={
					<Button
						variant="outline"
						size="sm"
						className="db-toolbar__button"
						data-active={sort !== null}
						disabled={columns.length === 0}
					/>
				}
			>
				<ArrowUpDown size={14} aria-hidden="true" />
				Sort
				{sort === null ? null : (
					<span className="db-toolbar__button-count">1</span>
				)}
			</PopoverTrigger>
			<PopoverContent align="start" className="db-toolbar__popover">
				<PopoverTitle className="db-toolbar__popover-title">
					Sort rows
				</PopoverTitle>
				<div className="db-toolbar__popover-body">
					<Select
						value={column}
						onValueChange={(next: unknown) => {
							const name = String(next);
							setDraft(name);
							onSortChange({ column: name, direction });
						}}
					>
						<SelectTrigger className="db-toolbar__popover-control">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{columns.map((name) => (
								<SelectItem key={name} value={name}>
									{name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>

					<div className="db-toolbar__directions">
						<Button
							variant={direction === "asc" ? "secondary" : "ghost"}
							size="sm"
							className="db-toolbar__direction"
							disabled={column === ""}
							onClick={() => onSortChange({ column, direction: "asc" })}
						>
							<ArrowUp size={13} aria-hidden="true" />
							Ascending
						</Button>
						<Button
							variant={direction === "desc" ? "secondary" : "ghost"}
							size="sm"
							className="db-toolbar__direction"
							disabled={column === ""}
							onClick={() => onSortChange({ column, direction: "desc" })}
						>
							<ArrowDown size={13} aria-hidden="true" />
							Descending
						</Button>
					</div>

					{sort === null ? null : (
						<Button
							variant="ghost"
							size="xs"
							onClick={() => onSortChange(null)}
						>
							Clear sort
						</Button>
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
};

const ColumnsPopover = ({
	columns,
	hidden,
	onHiddenChange,
}: Pick<
	ExplorerToolbarProps,
	"columns" | "hidden" | "onHiddenChange"
>): ReactElement => {
	const hiddenCount = columns.filter((name) => hidden[name] === true).length;

	return (
		<Popover>
			<PopoverTrigger
				render={
					<Button
						variant="outline"
						size="sm"
						className="db-toolbar__button"
						data-active={hiddenCount > 0}
						disabled={columns.length === 0}
					/>
				}
			>
				<Columns3 size={14} aria-hidden="true" />
				Columns
				{hiddenCount === 0 ? null : (
					<span className="db-toolbar__button-count">
						{columns.length - hiddenCount}/{columns.length}
					</span>
				)}
			</PopoverTrigger>
			<PopoverContent align="start" className="db-toolbar__popover">
				<PopoverTitle className="db-toolbar__popover-title">
					Visible columns
				</PopoverTitle>
				<div className="db-toolbar__columns">
					{columns.map((name) => {
						const visible = hidden[name] !== true;
						return (
							<label className="db-toolbar__column" key={name}>
								<Checkbox
									checked={visible}
									onCheckedChange={(next: boolean) => {
										const rest = { ...hidden };
										if (next) delete rest[name];
										else rest[name] = true;
										onHiddenChange(rest);
									}}
								/>
								<span className="db-toolbar__column-name">{name}</span>
							</label>
						);
					})}
				</div>
				{hiddenCount === 0 ? null : (
					<Button variant="ghost" size="xs" onClick={() => onHiddenChange({})}>
						Show all
					</Button>
				)}
			</PopoverContent>
		</Popover>
	);
};

export const ExplorerToolbar = ({
	view,
	columns,
	filterColumns,
	filters,
	onFiltersChange,
	sort,
	onSortChange,
	hidden,
	onHiddenChange,
	tookMs,
	limit,
	onLimitChange,
	rangeStart,
	rangeEnd,
	total,
	counting,
	onCount,
	canPrevious,
	canNext,
	onPrevious,
	onNext,
	isFetching,
	onRefresh,
}: ExplorerToolbarProps): ReactElement => {
	const panel = useContext(LeftPanelContext);
	// The route's schema stays the reader of `view`; nuqs owns only the write,
	// so a tab click is one replace navigation and touches no other key.
	const [, setView] = useQueryState("view", viewParser);

	return (
		<div className="db-toolbar">
			<Button
				variant="ghost"
				size="icon-sm"
				className="db-toolbar__icon"
				aria-label={panel.collapsed ? "Show table list" : "Hide table list"}
				title={panel.collapsed ? "Show table list" : "Hide table list"}
				onClick={panel.toggle}
			>
				{panel.collapsed ? (
					<PanelLeft size={15} aria-hidden="true" />
				) : (
					<PanelLeftClose size={15} aria-hidden="true" />
				)}
			</Button>

			<nav className="db-tabs" aria-label="Table view">
				{VIEWS.map((item) => (
					<Button
						key={item.value}
						variant="ghost"
						size="xs"
						className="db-tabs__tab"
						data-active={view === item.value}
						onClick={() => {
							void setView(item.value);
						}}
					>
						{item.label}
					</Button>
				))}
			</nav>

			{view === "data" ? (
				<>
					<FilterPopover
						columns={filterColumns}
						filters={filters}
						onChange={onFiltersChange}
					/>
					<SortPopover
						columns={columns}
						sort={sort}
						onSortChange={onSortChange}
					/>
					<ColumnsPopover
						columns={columns}
						hidden={hidden}
						onHiddenChange={onHiddenChange}
					/>
				</>
			) : null}

			<div className="db-toolbar__spacer" />

			{view === "data" ? (
				<>
					{tookMs === null ? null : (
						<span className="db-toolbar__took" title="Time the lane spent">
							{Math.round(tookMs)}ms
						</span>
					)}

					<Select
						value={String(limit)}
						onValueChange={(next: unknown) => {
							const size = Number(next);
							if (Number.isFinite(size)) onLimitChange(size);
						}}
					>
						<SelectTrigger
							className="db-toolbar__limit"
							aria-label="Rows per page"
						>
							<SelectValue>
								{(selected: unknown) => String(selected)}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{PAGE_SIZES.map((size) => (
								<SelectItem key={size} value={String(size)}>
									{size}
								</SelectItem>
							))}
						</SelectContent>
					</Select>

					<span className="db-toolbar__range">
						{rangeEnd === 0
							? "No rows"
							: `${COUNT.format(rangeStart)} - ${COUNT.format(rangeEnd)}`}
						{total === null ? null : ` of ${COUNT.format(total)}`}
					</span>

					{/* An exact total is a full scan, so it stays on demand: the
					    "of ?" affordance is the only thing that orders one. */}
					{total === null ? (
						<Button
							variant="ghost"
							size="xs"
							className="db-toolbar__count"
							title="Count every matching row"
							disabled={counting}
							onClick={onCount}
						>
							<Sigma size={12} aria-hidden="true" />
							{counting ? "counting…" : "of ?"}
						</Button>
					) : null}

					<Button
						variant="ghost"
						size="icon-sm"
						className="db-toolbar__icon"
						aria-label="Previous page"
						title="Previous page"
						disabled={!canPrevious}
						onClick={onPrevious}
					>
						<ChevronLeft size={15} aria-hidden="true" />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						className="db-toolbar__icon"
						aria-label="Next page"
						title="Next page"
						disabled={!canNext}
						onClick={onNext}
					>
						<ChevronRight size={15} aria-hidden="true" />
					</Button>
				</>
			) : null}

			<Button
				variant="ghost"
				size="icon-sm"
				className="db-toolbar__icon"
				aria-label="Refresh rows"
				title="Refresh"
				data-busy={isFetching}
				disabled={isFetching}
				onClick={onRefresh}
			>
				<RefreshCw size={15} aria-hidden="true" />
			</Button>
		</div>
	);
};
