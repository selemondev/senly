import { Button } from "@senly/ui/react/button";
import { Skeleton } from "@senly/ui/react/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/react/table";
import { ChevronRight } from "lucide-react";
import { Fragment, useLayoutEffect, useMemo, useRef } from "react";
import type { MouseEvent, ReactElement, ReactNode, RefObject } from "react";

import "../routes/domain.css";
import { ColumnHeader } from "./data-table/column-header";

import "./data-table/data-table.css";
import { RowActionsMenu } from "./data-table/row-actions";
import type { RowActions } from "./data-table/row-actions";
import type { SortState } from "./data-table/sort-menu";
import type { DomainColumn } from "./domain-columns";
import {
	cellClassName,
	columnAlign,
	columnsParam,
	headerClassName,
	resolveColumns,
	skeletonRowCount,
} from "./domain-columns";

const ROW_LINK = ".domain-rows__link";

const followRowLink = (event: MouseEvent<HTMLTableRowElement>): void => {
	if (
		!(event.target instanceof Element) ||
		!event.currentTarget.contains(event.target) ||
		event.target.closest(
			"a, button, input, select, textarea, [role='button']",
		) !== null
	) {
		return;
	}
	if (window.getSelection()?.isCollapsed === false) return;
	event.currentTarget.querySelector<HTMLAnchorElement>(ROW_LINK)?.click();
};

export const DomainEmpty = ({
	icon,
	title,
	body,
	action,
}: {
	icon?: ReactNode;
	title: string;
	body: string;
	action?: ReactNode;
}): ReactElement => (
	<div className="domain-empty">
		{icon === undefined ? null : (
			<span className="domain-empty__icon" aria-hidden="true">
				{icon}
			</span>
		)}
		<p className="domain-empty__title">{title}</p>
		<p className="domain-empty__body">{body}</p>
		{action ?? null}
	</div>
);

export type DomainExpandedRow<T> = {
	isExpanded: (row: T) => boolean;
	onToggle: (row: T) => void;
	toggleLabel: (row: T) => string;
	render: (row: T) => ReactNode;
};

export type DomainListTableProps<T extends { id: string }> = {
	label: string;
	columns: ReadonlyArray<DomainColumn<T>>;
	visibleColumns?: string | undefined;
	rows: ReadonlyArray<T>;
	pending: boolean;
	fetching: boolean;
	limit: number;
	rowsRef?: RefObject<HTMLDivElement | null>;
	empty: ReactNode;
	expandedRow?: DomainExpandedRow<T>;
	sort?: SortState;
	onColumnsChange?: (columns: string | undefined) => void;
	rowActions?: (row: T) => RowActions;
};

const HIDDEN_FIRST = ["4", "3", "2"] as const;

export const DomainListTable = <T extends { id: string }>({
	label,
	columns: allColumns,
	visibleColumns,
	rows,
	pending,
	fetching,
	limit,
	rowsRef,
	empty,
	expandedRow,
	sort,
	onColumnsChange,
	rowActions,
}: DomainListTableProps<T>): ReactElement => {
	const columns = useMemo(
		() => resolveColumns(allColumns, visibleColumns),
		[allColumns, visibleColumns],
	);
	const hideColumn = (id: string): (() => void) | undefined => {
		if (onColumnsChange === undefined || columns.length === 1) return undefined;
		return () =>
			onColumnsChange(
				columnsParam(
					allColumns,
					new Set(
						columns.flatMap((column) => (column.id === id ? [] : [column.id])),
					),
				),
			);
	};
	const extraColumns =
		(expandedRow === undefined ? 0 : 1) + (rowActions === undefined ? 0 : 1);

	const tableRef = useRef<HTMLTableElement>(null);
	useLayoutEffect(() => {
		const table = tableRef.current;
		const container = table?.parentElement;
		if (table === null || container === null || container === undefined) {
			return;
		}
		const fit = (): void => {
			table.removeAttribute("data-fit");
			for (const priority of HIDDEN_FIRST) {
				if (container.scrollWidth <= container.clientWidth) return;
				table.dataset.fit = priority;
			}
		};
		fit();
		let width = container.clientWidth;
		const observer = new ResizeObserver(() => {
			if (container.clientWidth === width) return;
			width = container.clientWidth;
			fit();
		});
		observer.observe(container);
		return () => observer.disconnect();
	}, [rows, columns, pending]);

	return (
		<div
			ref={rowsRef}
			className="domain-rows"
			data-busy={fetching}
			aria-busy={fetching}
		>
			<Table
				ref={tableRef}
				className="domain-rows__table"
				density="compact"
				stickyFirstColumn
				stickyLastColumn={rowActions !== undefined}
				aria-label={label}
			>
				<TableHeader>
					<TableRow>
						{expandedRow === undefined ? null : (
							<TableHead className="domain-rows__expand">
								<span className="studio-visually-hidden">Expand</span>
							</TableHead>
						)}
						{columns.map((column) => (
							<TableHead
								key={column.id}
								className={headerClassName(column.kind)}
								data-priority={column.priority}
								aria-sort={
									column.sortable === true && sort !== undefined
										? sort.value === "asc"
											? "ascending"
											: "descending"
										: undefined
								}
							>
								{column.hideHeader === true ? (
									<span className="studio-visually-hidden">
										{column.header}
									</span>
								) : (
									<ColumnHeader
										header={column.header}
										align={columnAlign(column.kind)}
										sort={column.sortable === true ? sort : undefined}
										onHide={
											column.required === true
												? undefined
												: hideColumn(column.id)
										}
									/>
								)}
							</TableHead>
						))}
						{rowActions === undefined ? null : (
							<TableHead className="row-actions">
								<span className="studio-visually-hidden">Actions</span>
							</TableHead>
						)}
					</TableRow>
				</TableHeader>
				<TableBody>
					{pending ? (
						Array.from({ length: skeletonRowCount(limit) }, (_, index) => (
							<TableRow
								key={index}
								className="domain-rows__row"
								aria-hidden="true"
							>
								{expandedRow === undefined ? null : (
									<TableCell className="domain-rows__expand" />
								)}
								{columns.map((column) => (
									<TableCell
										key={column.id}
										className={cellClassName(column)}
										data-priority={column.priority}
									>
										<Skeleton className="domain-line" data-kind={column.kind} />
									</TableCell>
								))}
								{rowActions === undefined ? null : (
									<TableCell className="row-actions" />
								)}
							</TableRow>
						))
					) : rows.length === 0 ? (
						<TableRow className="domain-rows__row domain-rows__row--empty">
							<TableCell colSpan={columns.length + extraColumns}>
								{empty}
							</TableCell>
						</TableRow>
					) : (
						rows.map((row) => (
							<Fragment key={row.id}>
								<TableRow className="domain-rows__row" onClick={followRowLink}>
									{expandedRow === undefined ? null : (
										<TableCell className="domain-rows__expand">
											<Button
												variant="ghost"
												size="icon-xs"
												aria-label={expandedRow.toggleLabel(row)}
												aria-expanded={expandedRow.isExpanded(row)}
												onClick={() => expandedRow.onToggle(row)}
											>
												<ChevronRight
													aria-hidden="true"
													className="domain-rows__chevron"
													data-expanded={expandedRow.isExpanded(row)}
												/>
											</Button>
										</TableCell>
									)}
									{columns.map((column) => (
										<TableCell
											key={column.id}
											className={cellClassName(column)}
											data-priority={column.priority}
											title={column.title?.(row)}
										>
											{column.cell(row)}
										</TableCell>
									))}
									{rowActions === undefined ? null : (
										<TableCell className="row-actions">
											<RowActionsMenu id={row.id} actions={rowActions(row)} />
										</TableCell>
									)}
								</TableRow>
								{expandedRow?.isExpanded(row) === true ? (
									<TableRow className="domain-rows__row domain-rows__row--expanded">
										<TableCell colSpan={columns.length + extraColumns}>
											{expandedRow.render(row)}
										</TableCell>
									</TableRow>
								) : null}
							</Fragment>
						))
					)}
				</TableBody>
			</Table>
		</div>
	);
};
