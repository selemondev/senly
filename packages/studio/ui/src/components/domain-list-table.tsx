import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import type { MouseEvent, ReactElement, ReactNode, RefObject } from "react";

import "../routes/domain.css";
import type { DomainColumn } from "./domain-columns";
import {
	cellClassName,
	headerClassName,
	skeletonRowCount,
} from "./domain-columns";

/** The row's real link to its record; J/K step through the same elements. */
const ROW_LINK = ".domain-rows__link";

/**
 * A click anywhere in a row follows its primary link, unless it landed on a
 * control of its own or ends a text selection, so copying a cell's text never
 * navigates. Clicking the real `<Link>` keeps its state, and the link itself
 * already handles Cmd/Ctrl- and middle-click.
 */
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
	title,
	body,
	action,
}: {
	title: string;
	body: string;
	action?: ReactNode;
}): ReactElement => (
	<div className="domain-empty">
		<p className="domain-empty__title">{title}</p>
		<p className="domain-empty__body">{body}</p>
		{action ?? null}
	</div>
);

export type DomainListTableProps<T extends { id: string }> = {
	/** The table's accessible name, e.g. "Customers". */
	label: string;
	columns: ReadonlyArray<DomainColumn<T>>;
	rows: ReadonlyArray<T>;
	/** The first page is still in flight: draw the skeleton. */
	pending: boolean;
	/** Any read is in flight: dim the rows on screen. */
	fetching: boolean;
	limit: number;
	/** The `.domain-rows` element `useListHotkeys` steps through. */
	rowsRef?: RefObject<HTMLDivElement | null>;
	/** Shown in one full-width row when there are no rows. */
	empty: ReactNode;
};

export const DomainListTable = <T extends { id: string }>({
	label,
	columns,
	rows,
	pending,
	fetching,
	limit,
	rowsRef,
	empty,
}: DomainListTableProps<T>): ReactElement => (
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
					{columns.map((column) => (
						<TableHead
							key={column.id}
							className={headerClassName(column.kind)}
							data-priority={column.priority}
						>
							{column.header}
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
						<TableCell colSpan={columns.length}>{empty}</TableCell>
					</TableRow>
				) : (
					rows.map((row) => (
						<TableRow
							key={row.id}
							className="domain-rows__row"
							onClick={followRowLink}
						>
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
					))
				)}
			</TableBody>
		</Table>
	</div>
);
