import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import {
	Field,
	FieldControl,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/react/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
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

import "../domain.css";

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
	columns: ColumnMeta[] | null;
	filters: RowFilter[];
	onChange: (next: RowFilter[]) => void;
};

export const FilterPopover = ({
	columns,
	filters,
	onChange,
}: FilterProps): ReactElement => {
	const [open, setOpen] = useState(false);
	const [chosenColumn, setChosenColumn] = useState<string | null>(null);
	const column =
		columns?.find((item) => item.name === chosenColumn)?.name ??
		columns?.[0]?.name ??
		"";
	const [operator, setOperator] = useState<FilterOperator>("eq");
	const [value, setValue] = useState("");
	const [attempted, setAttempted] = useState(false);

	const unary = UNARY_OPERATORS.includes(operator);
	const missingColumn = column === "";
	const missingValue = !unary && value === "";

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setAttempted(false);
			}}
		>
			<PopoverTrigger
				render={
					<Button
						variant="outline"
						data-selected={filters.length > 0}
						size="sm"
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
						if (missingColumn || missingValue) {
							setAttempted(true);
							event.currentTarget
								.querySelector<HTMLElement>(
									missingColumn
										? '[role="combobox"]'
										: 'input:not([type="hidden"])',
								)
								?.focus();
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
					<Field
						required
						className="db-filters__field"
						invalid={attempted && missingColumn}
					>
						<FieldLabel>Column</FieldLabel>
						<Select value={column} onValueChange={setChosenColumn}>
							<SelectTrigger
								className="db-filters__control"
								translate="no"
								aria-invalid={attempted && missingColumn ? true : undefined}
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{(columns ?? []).map((meta) => (
									<SelectItem key={meta.name} value={meta.name} translate="no">
										{meta.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						{attempted && missingColumn ? (
							<FieldError match>
								This table has no columns to filter on.
							</FieldError>
						) : null}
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
							required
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

					<Button type="submit" size="sm" pending={columns === null}>
						Add filter
					</Button>
				</form>
			</PopoverContent>
		</Popover>
	);
};

export const FilterChips = ({
	filters,
	onChange,
}: Omit<FilterProps, "columns">): ReactElement => (
	<div className="db-filters">
		{filters.map((filter, index) => (
			<div
				key={`${index}:${filter.column}:${filter.operator}:${filter.value ?? ""}`}
				className="domain-chip-group domain-chip-group--filter"
			>
				<Badge
					variant="outline"
					className="domain-chip"
					title={describeFilter(filter)}
				>
					<span className="db-filters__chip-column" translate="no">
						{filter.column}
					</span>
					<span className="db-filters__chip-operator">
						{OPERATOR_LABELS[filter.operator]}
					</span>
					{UNARY_OPERATORS.includes(filter.operator) ? null : (
						<span className="db-filters__chip-value" translate="no">
							{filter.value}
						</span>
					)}
				</Badge>
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={`Remove filter on ${filter.column}`}
					onClick={() =>
						onChange(filters.filter((_, position) => position !== index))
					}
				>
					<X aria-hidden="true" />
				</Button>
			</div>
		))}

		<Button variant="ghost" size="xs" onClick={() => onChange([])}>
			Clear filters
		</Button>
	</div>
);

export const describeFilter = (filter: RowFilter): string =>
	UNARY_OPERATORS.includes(filter.operator)
		? `${filter.column} ${OPERATOR_LABELS[filter.operator]}`
		: `${filter.column} ${OPERATOR_LABELS[filter.operator]} ${filter.value ?? ""}`;
