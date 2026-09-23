import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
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
	// Submit stays enabled: pressing it with no value is what surfaces the
	// message saying what is missing, rather than a button that says nothing.
	const [attempted, setAttempted] = useState(false);

	const unary = UNARY_OPERATORS.includes(operator);
	const missingValue = !unary && value === "";

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button
						variant={filters.length === 0 ? "outline" : "secondary"}
						size="sm"
						className="db-toolbar__button"
					/>
				}
			>
				<ListFilter aria-hidden="true" data-icon="inline-start" />
				<span className="db-toolbar__label">Filters</span>
				{filters.length === 0 ? null : (
					<Badge variant="outline">{filters.length}</Badge>
				)}
			</PopoverTrigger>
			<PopoverContent align="start" className="db-filters__popover">
				<PopoverTitle>Filter rows</PopoverTitle>
				<form
					className="db-filters__form"
					onSubmit={(event) => {
						event.preventDefault();
						if (missingValue) {
							setAttempted(true);
							return;
						}
						onChange([
							...filters,
							{ column, operator, value: unary ? undefined : value },
						]);
						setValue("");
						setAttempted(false);
						setOpen(false);
					}}
				>
					<Field className="db-filters__field">
						<FieldLabel>Column</FieldLabel>
						<Select
							value={column}
							onValueChange={(next: unknown) => setChosenColumn(String(next))}
						>
							<SelectTrigger className="db-filters__control" translate="no">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{columns.map((meta) => (
									<SelectItem key={meta.name} value={meta.name} translate="no">
										{meta.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>

					<Field className="db-filters__field">
						<FieldLabel>Operator</FieldLabel>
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
					</Field>

					{unary ? null : (
						<Field
							className="db-filters__field"
							invalid={attempted && missingValue}
						>
							<FieldLabel>Value</FieldLabel>
							<FieldControl
								value={value}
								onChange={(event) => setValue(event.target.value)}
								className="db-filters__control"
								spellCheck={false}
							/>
							{attempted && missingValue ? (
								<FieldError match>
									Enter a value to compare the column against.
								</FieldError>
							) : null}
						</Field>
					)}

					{/* Disabled only while the schema has not named a column yet. */}
					<Button type="submit" size="sm" disabled={column === ""}>
						Add filter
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
				<span
					className="db-filters__chip-column"
					title={filter.column}
					translate="no"
				>
					{filter.column}
				</span>
				<span className="db-filters__chip-operator">
					{OPERATOR_LABELS[filter.operator]}
				</span>
				{UNARY_OPERATORS.includes(filter.operator) ? null : (
					<span
						className="db-filters__chip-value"
						title={filter.value}
						translate="no"
					>
						{filter.value}
					</span>
				)}
				<Button
					variant="ghost"
					size="icon-xs"
					className="db-filters__chip-remove"
					aria-label={`Remove filter on ${filter.column}`}
					onClick={() =>
						onChange(filters.filter((_, position) => position !== index))
					}
				>
					<X aria-hidden="true" />
				</Button>
			</span>
		))}

		<Button variant="ghost" size="xs" onClick={() => onChange([])}>
			Clear filters
		</Button>
	</div>
);

/**
 * One filter as the sentence a reader would say — `first_name = Amina`,
 * `external_id is null` — for copy that has to name what matched nothing.
 */
export const describeFilter = (filter: RowFilter): string =>
	UNARY_OPERATORS.includes(filter.operator)
		? `${filter.column} ${OPERATOR_LABELS[filter.operator]}`
		: `${filter.column} ${OPERATOR_LABELS[filter.operator]} ${filter.value ?? ""}`;
