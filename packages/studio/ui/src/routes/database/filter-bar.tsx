import { Button } from "@senly/ui/button";
import { Input } from "@senly/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { ListFilter, X } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import {
	filterOperatorSchema,
	UNARY_OPERATORS,
} from "../../../../src/lanes/database/contract";
import type {
	ColumnMeta,
	FilterOperator,
	RowFilter,
} from "../../../../src/lanes/database/contract";

const OPERATOR_LABELS: Record<FilterOperator, string> = {
	eq: "=",
	ne: "≠",
	contains: "contains",
	starts_with: "starts with",
	gt: ">",
	gte: "≥",
	lt: "<",
	lte: "≤",
	is_null: "is null",
	is_not_null: "is not null",
};

const OPERATORS = filterOperatorSchema.options;

type FilterProps = {
	columns: ColumnMeta[];
	filters: RowFilter[];
	onChange: (next: RowFilter[]) => void;
};

/**
 * The toolbar's `Filters` control: one button that opens the add-filter form.
 * Filters are the URL's, not the component's — this only proposes the next
 * list. The page turns it into a `navigate({ replace: true })`, so a filtered
 * view is always a link someone else can open.
 */
export const FilterPopover = ({
	columns,
	filters,
	onChange,
}: FilterProps): ReactElement => {
	const [open, setOpen] = useState(false);
	// The default is derived, not seeded into state: this control mounts while
	// the schema is still loading, and a seeded `columns[0]` would stay empty
	// forever once the columns arrive.
	const [chosenColumn, setChosenColumn] = useState<string | null>(null);
	const column = chosenColumn ?? columns[0]?.name ?? "";
	const [operator, setOperator] = useState<FilterOperator>("eq");
	const [value, setValue] = useState("");

	const unary = UNARY_OPERATORS.includes(operator);
	const canAdd = column !== "" && (unary || value !== "");

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button
						variant="outline"
						size="sm"
						className="db-toolbar__button"
						data-active={filters.length > 0}
					/>
				}
			>
				<ListFilter size={14} aria-hidden="true" />
				Filters
				{filters.length === 0 ? null : (
					<span className="db-toolbar__button-count">{filters.length}</span>
				)}
			</PopoverTrigger>
			<PopoverContent align="start" className="db-filters__popover">
				<PopoverTitle className="db-filters__popover-title">
					Filter rows
				</PopoverTitle>
				<form
					className="db-filters__form"
					onSubmit={(event) => {
						event.preventDefault();
						if (!canAdd) return;
						onChange([
							...filters,
							{ column, operator, value: unary ? undefined : value },
						]);
						setValue("");
						setOpen(false);
					}}
				>
					<Select
						value={column}
						onValueChange={(next: unknown) => setChosenColumn(String(next))}
					>
						<SelectTrigger className="db-filters__control">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{columns.map((meta) => (
								<SelectItem key={meta.name} value={meta.name}>
									{meta.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>

					<Select
						value={operator}
						onValueChange={(next: unknown) => {
							const parsed = filterOperatorSchema.safeParse(next);
							if (parsed.success) setOperator(parsed.data);
						}}
					>
						<SelectTrigger className="db-filters__control">
							<SelectValue>
								{(selected: unknown) => {
									const parsed = filterOperatorSchema.safeParse(selected);
									return parsed.success ? OPERATOR_LABELS[parsed.data] : "";
								}}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{OPERATORS.map((item) => (
								<SelectItem key={item} value={item}>
									{OPERATOR_LABELS[item]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>

					{unary ? null : (
						<Input
							value={value}
							onChange={(event) => setValue(event.target.value)}
							placeholder="Value"
							aria-label="Filter value"
							className="db-filters__control"
							spellCheck={false}
						/>
					)}

					<Button type="submit" size="sm" disabled={!canAdd}>
						Apply
					</Button>
				</form>
			</PopoverContent>
		</Popover>
	);
};

/**
 * The applied filters, as removable chips. Rendered under the toolbar only
 * when there is at least one — an empty strip would eat a row of the grid.
 */
export const FilterChips = ({
	filters,
	onChange,
}: Omit<FilterProps, "columns">): ReactElement => (
	<div className="db-filters">
		{filters.map((filter, index) => (
			<span
				// Two identical filters are allowed (they narrow nothing, but
				// the URL may carry them), so the index is part of the key.
				key={`${index}:${filter.column}:${filter.operator}:${filter.value ?? ""}`}
				className="db-filters__chip"
			>
				<span className="db-filters__chip-column">{filter.column}</span>
				<span className="db-filters__chip-operator">
					{OPERATOR_LABELS[filter.operator]}
				</span>
				{UNARY_OPERATORS.includes(filter.operator) ? null : (
					<span className="db-filters__chip-value">{filter.value}</span>
				)}
				<button
					type="button"
					className="db-filters__chip-remove"
					aria-label={`Remove filter on ${filter.column}`}
					onClick={() =>
						onChange(filters.filter((_, position) => position !== index))
					}
				>
					<X size={11} aria-hidden="true" />
				</button>
			</span>
		))}

		<Button variant="ghost" size="xs" onClick={() => onChange([])}>
			Clear all
		</Button>
	</div>
);
