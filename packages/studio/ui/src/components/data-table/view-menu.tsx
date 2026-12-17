import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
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
	const customized = columnsParam(columns, visible) !== undefined;

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={<Button variant="outline" data-selected={customized} />}
				aria-label={`View: ${visible.size} of ${columns.length} columns visible`}
			>
				<Settings2 aria-hidden="true" data-icon="inline-start" />
				View
				{customized && (
					<Badge variant="secondary" className="data-table__count">
						{visible.size}/{columns.length}
					</Badge>
				)}
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="view-menu"
				aria-label="Visible columns"
			>
				<DropdownMenuLabel className="view-menu__heading">
					Visible columns
					<span className="data-table__count">
						{visible.size}/{columns.length}
					</span>
				</DropdownMenuLabel>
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
						<span className="view-menu__name" title={column.header}>
							{column.header}
						</span>
					</DropdownMenuCheckboxItem>
				))}
				<DropdownMenuSeparator />
				<DropdownMenuItem
					disabled={!customized}
					onClick={() => onChange(undefined)}
				>
					Reset to default
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
