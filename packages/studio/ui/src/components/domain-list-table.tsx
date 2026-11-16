import { Button } from "@senly/ui/button";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { ChevronRight } from "lucide-react";
import { Fragment, useMemo } from "react";
import type { MouseEvent, ReactElement, ReactNode, RefObject } from "react";

import "../routes/domain.css";
import type { DomainColumn } from "./domain-columns";
import {
	cellClassName,
	headerClassName,
	resolveColumns,
	skeletonRowCount,
} from "./domain-columns";

const ROW_LINK = ".domain-rows__link";

const followRowLink = (event: MouseEvent<HTMLTableRowElement>): void => {
	if (
		event.target instanceof Element &&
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
};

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
}: DomainListTableProps<T>): ReactElement => {
	const columns = useMemo(
		() => resolveColumns(allColumns, visibleColumns),
		[allColumns, visibleColumns],
	);
	return (
		<div
			ref={rowsRef}
			className="domain-rows"
			data-busy={fetching}
			aria-busy={fetching}
		>
			<Table
				className="domain-rows__table"
				density="compact"
				stickyFirstColumn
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
							>
								{column.hideHeader === true ? (
									<span className="studio-visually-hidden">
										{column.header}
									</span>
								) : (
									column.header
								)}
							</TableHead>
						))}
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
							</TableRow>
						))
					) : rows.length === 0 ? (
						<TableRow className="domain-rows__row domain-rows__row--empty">
							<TableCell
								colSpan={columns.length + (expandedRow === undefined ? 0 : 1)}
							>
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
								</TableRow>
								{expandedRow?.isExpanded(row) === true ? (
									<TableRow className="domain-rows__row domain-rows__row--expanded">
										<TableCell colSpan={columns.length + 1}>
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
