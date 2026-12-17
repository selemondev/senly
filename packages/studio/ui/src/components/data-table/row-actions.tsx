import { Button } from "@senly/ui/react/button";
import { useCopy } from "@senly/ui/react/copy-button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { Ellipsis } from "lucide-react";
import type { ReactElement } from "react";

import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { DetailMenuEntry } from "../detail-actions";
import type { DetailMenuItem } from "../detail-actions";
import { openInDatabaseMenuItem } from "../open-in-database";

import "./data-table.css";

export type RowActions = {
	open?: ReactElement;
	table: string;
	column?: string;
	items?: ReadonlyArray<DetailMenuItem>;
};

export const RowActionsMenu = ({
	id,
	actions,
}: {
	id: string;
	actions: RowActions;
}): ReactElement => {
	const copy = useCopy();
	const items = actions.items ?? [];
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						className="row-actions__trigger"
						aria-label={`Actions for ${id}`}
					/>
				}
			>
				<Ellipsis aria-hidden="true" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{actions.open === undefined ? null : (
					<DropdownMenuItem render={actions.open}>Open</DropdownMenuItem>
				)}
				<DropdownMenuItem onClick={() => copy({ text: id, subject: "ID" })}>
					Copy ID
				</DropdownMenuItem>
				<DropdownMenuItem
					render={
						openInDatabaseMenuItem({
							table: actions.table,
							id,
							column: actions.column,
						}).render
					}
				>
					{DETAIL_LABELS.openInDatabase}
				</DropdownMenuItem>
				{items.length === 0 ? null : <DropdownMenuSeparator />}
				{items.map((item) => (
					<DetailMenuEntry key={item.id} item={item} />
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
