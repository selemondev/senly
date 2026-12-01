import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/dropdown-menu";
import { Settings2 } from "lucide-react";
import type { ReactElement } from "react";

import { columnsParam, visibleColumnIds } from "../domain-columns";
import type { DomainColumn } from "../domain-columns";

import "./data-table.css";

export const ViewMenu = <T,>({
	columns,
	value,
	onChange,
}: {
	columns: ReadonlyArray<DomainColumn<T>>;
	value: string | undefined;
	onChange: (value: string | undefined) => void;
}): ReactElement => {
	const visible = new Set(visibleColumnIds(columns, value));
	const hidden = columns.length - visible.size;

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={<Button variant="outline" />}
				aria-label={
					hidden === 0
						? "View: choose visible columns"
						: `View: ${visible.size} of ${columns.length} columns visible`
				}
			>
				<Settings2 aria-hidden="true" data-icon="inline-start" />
				View
				{hidden === 0 ? null : (
					<Badge variant="secondary" className="data-table__count">
						{visible.size}/{columns.length}
					</Badge>
				)}
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="view-menu">
				{columns.map((column) => (
					<DropdownMenuCheckboxItem
						key={column.id}
						checked={visible.has(column.id)}
						disabled={
							column.required === true ||
							(visible.size === 1 && visible.has(column.id))
						}
						onCheckedChange={(next: boolean) => {
							const chosen = new Set(visible);
							if (next) chosen.add(column.id);
							else chosen.delete(column.id);
							onChange(columnsParam(columns, chosen));
						}}
					>
						<span className="view-menu__name">{column.header}</span>
					</DropdownMenuCheckboxItem>
				))}
				{value === undefined ? null : (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem onClick={() => onChange(undefined)}>
							Show default columns
						</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
