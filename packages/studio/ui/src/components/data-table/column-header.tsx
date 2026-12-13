import { Button } from "@senly/ui/react/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { ArrowDown, ArrowUp, EyeOff } from "lucide-react";
import type { ReactElement } from "react";

import { SortOptions, type SortState } from "./sort-menu";

import "./data-table.css";

export const ColumnHeader = ({
	header,
	align,
	sort,
	onHide,
}: {
	header: string;
	align: "start" | "end";
	sort?: SortState | undefined;
	onHide?: (() => void) | undefined;
}): ReactElement => {
	if (sort === undefined && onHide === undefined) return <>{header}</>;
	const SortIcon = sort?.value === "asc" ? ArrowUp : ArrowDown;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={`${header} column options`}
				render={
					<Button
						variant="ghost"
						size="xs"
						className="column-header"
						data-align={align}
					/>
				}
			>
				{header}
				{sort === undefined ? null : (
					<SortIcon aria-hidden="true" data-icon="inline-end" />
				)}
			</DropdownMenuTrigger>
			<DropdownMenuContent align={align} aria-label={`${header} column`}>
				{sort === undefined ? null : <SortOptions {...sort} />}
				{sort === undefined || onHide === undefined ? null : (
					<DropdownMenuSeparator />
				)}
				{onHide === undefined ? null : (
					<DropdownMenuItem onClick={onHide}>
						<EyeOff aria-hidden="true" />
						Hide column
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
