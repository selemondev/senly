import { Badge } from "@senly/ui/badge";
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
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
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

export type ExplorerToolbarProps = {
	view: TableView;
	onViewChange: (next: TableView) => void;
	columns: string[];
	/** Empty while the schema loads. */
	filterColumns: ColumnMeta[];
	filters: RowFilter[];
	onFiltersChange: (next: RowFilter[]) => void;
	sort: DataGridSort | null;
	onSortChange: (next: DataGridSort | null) => void;
	/** Columns the user hid; absent keys are visible. */
	hidden: Record<string, true>;
	onHiddenChange: (next: Record<string, true>) => void;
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
	// Derived, not seeded: this mounts before the schema loads, so a captured column would stay empty.
	const [draft, setDraft] = useState<string | null>(null);
	const column = sort?.column ?? draft ?? columns[0] ?? "";
	const direction = sort?.direction ?? "asc";

	return (
		<Popover>
			<PopoverTrigger
				render={
					<Button
						variant={sort === null ? "outline" : "secondary"}
						size="sm"
						className="db-toolbar__button"
						disabled={columns.length === 0}
					/>
				}
			>
				<ArrowUpDown aria-hidden="true" data-icon="inline-start" />
				<span className="db-toolbar__label">Sort</span>
				{sort === null ? null : <Badge variant="outline">1</Badge>}
			</PopoverTrigger>
			<PopoverContent align="start" className="db-toolbar__popover">
				<PopoverTitle>Sort rows</PopoverTitle>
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
							<ArrowUp aria-hidden="true" data-icon="inline-start" />
							Ascending
						</Button>
						<Button
							variant={direction === "desc" ? "secondary" : "ghost"}
							size="sm"
							className="db-toolbar__direction"
							disabled={column === ""}
							onClick={() => onSortChange({ column, direction: "desc" })}
						>
							<ArrowDown aria-hidden="true" data-icon="inline-start" />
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
						variant={hiddenCount === 0 ? "outline" : "secondary"}
						size="sm"
						className="db-toolbar__button"
						disabled={columns.length === 0}
					/>
				}
			>
				<Columns3 aria-hidden="true" data-icon="inline-start" />
				<span className="db-toolbar__label">Columns</span>
				{hiddenCount === 0 ? null : (
					<Badge variant="outline">
						{columns.length - hiddenCount}/{columns.length}
					</Badge>
				)}
			</PopoverTrigger>
			<PopoverContent align="start" className="db-toolbar__popover">
				<PopoverTitle>Visible columns</PopoverTitle>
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
	onViewChange,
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

	return (
		<div className="db-toolbar db-toolbar--wrap">
			<div className="db-toolbar__group">
				<Button
					variant="ghost"
					size="icon-sm"
					className="db-toolbar__icon"
					aria-label={panel.collapsed ? "Show table list" : "Hide table list"}
					title={panel.collapsed ? "Show table list" : "Hide table list"}
					onClick={panel.toggle}
				>
					{panel.collapsed ? (
						<PanelLeft aria-hidden="true" />
					) : (
						<PanelLeftClose aria-hidden="true" />
					)}
				</Button>

				<Tabs
					value={view}
					onValueChange={(next: unknown) => {
						const parsed = VIEWS.find((item) => item.value === next);
						if (parsed !== undefined) onViewChange(parsed.value);
					}}
					className="db-toolbar__tabs"
				>
					<TabsList aria-label="Table view">
						{VIEWS.map((item) => (
							<TabsTrigger key={item.value} value={item.value}>
								{item.label}
							</TabsTrigger>
						))}
					</TabsList>
				</Tabs>
			</div>

			{view === "data" ? (
				<div className="db-toolbar__group">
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
				</div>
			) : null}

			<div className="db-toolbar__group db-toolbar__group--end">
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
								size="sm"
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

						{/* A status region, because paging and counting change this line without moving focus. */}
						<span className="db-toolbar__range" role="status">
							{rangeEnd === 0
								? "No rows"
								: `${COUNT.format(rangeStart)}–${COUNT.format(rangeEnd)}`}
							{total === null ? null : ` of ${COUNT.format(total)}`}
						</span>

						{/* An exact total is a full scan, so it is only counted on request. */}
						{total === null ? (
							<Button
								variant="ghost"
								size="xs"
								className="db-toolbar__count"
								title="Count every matching row"
								disabled={counting}
								onClick={onCount}
							>
								<Sigma aria-hidden="true" data-icon="inline-start" />
								{counting ? "Counting…" : "Count"}
							</Button>
						) : null}

						<Button
							variant="ghost"
							size="icon-sm"
							className="db-toolbar__icon"
							aria-label="Previous page"
							title="Previous page"
							disabled={!canPrevious}
							focusableWhenDisabled
							onClick={onPrevious}
						>
							<ChevronLeft aria-hidden="true" />
						</Button>
						<Button
							variant="ghost"
							size="icon-sm"
							className="db-toolbar__icon"
							aria-label="Next page"
							title="Next page"
							disabled={!canNext}
							focusableWhenDisabled
							onClick={onNext}
						>
							<ChevronRight aria-hidden="true" />
						</Button>
					</>
				) : null}

				<Button
					variant="ghost"
					size="icon-sm"
					className="db-toolbar__icon"
					aria-label={view === "data" ? "Refresh rows" : "Refresh structure"}
					title={view === "data" ? "Refresh rows" : "Refresh structure"}
					data-busy={isFetching}
					disabled={isFetching}
					onClick={onRefresh}
				>
					<RefreshCw aria-hidden="true" />
				</Button>
			</div>
		</div>
	);
};
