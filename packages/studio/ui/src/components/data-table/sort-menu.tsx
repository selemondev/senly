import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { ArrowUpDown } from "lucide-react";
import type { ReactElement } from "react";

import { isSortOrder, SORT_ORDER_DEFAULT, SORT_ORDERS } from "./search-fields";
import type { SortOrder } from "./search-fields";

import "./data-table.css";

export const SORT_ORDER_LABELS: Record<SortOrder, string> = {
	desc: "Newest first",
	asc: "Oldest first",
};

export type SortState = {
	value: SortOrder;
	onChange: (value: SortOrder) => void;
};

export const SortMenu = ({ value, onChange }: SortState): ReactElement => (
	<DropdownMenu>
		<DropdownMenuTrigger
			render={<Button variant="outline" />}
			aria-label={`Sort: ${SORT_ORDER_LABELS[value]}`}
		>
			<ArrowUpDown aria-hidden="true" data-icon="inline-start" />
			Sort
			{value === SORT_ORDER_DEFAULT ? null : (
				<Badge variant="secondary" className="data-table__count">
					1
				</Badge>
			)}
		</DropdownMenuTrigger>
		<DropdownMenuContent align="end">
			<DropdownMenuRadioGroup
				aria-label="Sort by creation"
				value={value}
				onValueChange={(next: string) => {
					if (isSortOrder(next)) onChange(next);
				}}
			>
				{SORT_ORDERS.map((order) => (
					<DropdownMenuRadioItem key={order} value={order} closeOnClick>
						{SORT_ORDER_LABELS[order]}
					</DropdownMenuRadioItem>
				))}
			</DropdownMenuRadioGroup>
		</DropdownMenuContent>
	</DropdownMenu>
);
