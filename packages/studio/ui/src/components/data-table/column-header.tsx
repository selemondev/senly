import { Button } from "@senly/ui/react/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { ArrowDown, ArrowUp, EyeOff } from "lucide-react";
import type { ReactElement } from "react";

import { isSortOrder } from "./search-fields";
import type { SortState } from "./sort-menu";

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
			<DropdownMenuContent align={align}>
				{sort === undefined ? null : (
					<DropdownMenuRadioGroup
						aria-label={`Sort by ${header}`}
						value={sort.value}
						onValueChange={(next: string) => {
							if (isSortOrder(next)) sort.onChange(next);
						}}
					>
						<DropdownMenuRadioItem value="asc" closeOnClick>
							<ArrowUp aria-hidden="true" />
							Asc
						</DropdownMenuRadioItem>
						<DropdownMenuRadioItem value="desc" closeOnClick>
							<ArrowDown aria-hidden="true" />
							Desc
						</DropdownMenuRadioItem>
					</DropdownMenuRadioGroup>
				)}
				{sort === undefined || onHide === undefined ? null : (
					<DropdownMenuSeparator />
				)}
				{onHide === undefined ? null : (
					<DropdownMenuItem onClick={onHide}>
						<EyeOff aria-hidden="true" />
						Hide
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
