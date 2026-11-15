import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Checkbox } from "@senly/ui/checkbox";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/popover";
import { Columns3 } from "lucide-react";
import type { ReactElement } from "react";

import { columnsParam, visibleColumnIds } from "./domain-columns";
import type { DomainColumn } from "./domain-columns";

export const ColumnsMenu = <T,>({
	columns,
	value,
	onChange,
}: {
	columns: ReadonlyArray<DomainColumn<T>>;
	value: string | undefined;
	onChange: (value: string | undefined) => void;
}): ReactElement => {
	const visible = new Set(visibleColumnIds(columns, value));
	const hiddenCount = columns.length - visible.size;

	return (
		<Popover>
			<PopoverTrigger
				render={
					<Button variant={hiddenCount === 0 ? "outline" : "secondary"} />
				}
				aria-label="Choose visible columns"
			>
				<Columns3 aria-hidden="true" data-icon="inline-start" />
				Columns
				{hiddenCount === 0 ? null : (
					<Badge variant="outline">
						{visible.size}/{columns.length}
					</Badge>
				)}
			</PopoverTrigger>
			<PopoverContent align="end" className="domain-columns">
				<PopoverTitle>Visible columns</PopoverTitle>
				<div className="domain-columns__list">
					{columns.map((column) => (
						<label className="domain-columns__item" key={column.id}>
							<Checkbox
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
							/>
							<span className="domain-columns__name">{column.header}</span>
						</label>
					))}
				</div>
				{value === undefined ? null : (
					<Button variant="ghost" size="xs" onClick={() => onChange(undefined)}>
						Show default columns
					</Button>
				)}
			</PopoverContent>
		</Popover>
	);
};
