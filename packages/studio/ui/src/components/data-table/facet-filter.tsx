import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import {
	InputGroup,
	InputGroupButton,
	InputGroupText,
} from "@senly/ui/react/input-group";
import { Separator } from "@senly/ui/react/separator";
import { ChevronDown, X } from "lucide-react";
import { useRef } from "react";
import type { ReactElement, ReactNode } from "react";

import type { StatusTone } from "../../lib/domain-format";
import { StatusBadge } from "../status-badge";

import "./data-table.css";

export type FacetOption = {
	value: string;
	label: string;
	tone?: StatusTone;
	icon?: ReactNode;
};

export type FacetFilterProps = {
	title: string;
	options: ReadonlyArray<FacetOption>;
	counts?: Readonly<Record<string, number>> | undefined;
	selected: readonly string[];
	onChange: (values: string[]) => void;
};

const COUNT = new Intl.NumberFormat();

export const FacetFilter = ({
	title,
	options,
	counts,
	selected,
	onChange,
}: FacetFilterProps): ReactElement => {
	const trigger = useRef<HTMLButtonElement>(null);
	const chosen = new Set(selected);
	const labels = options
		.filter(({ value }) => chosen.has(value))
		.map(({ label }) => label);
	const summary = labels.join(", ");
	const active = labels.length > 0;
	const clearLabel = `Clear ${title.toLowerCase()} filter`;
	const toggle = (value: string, on: boolean): void => {
		onChange(
			options.flatMap((option) =>
				option.value === value
					? on
						? [value]
						: []
					: chosen.has(option.value)
						? [option.value]
						: [],
			),
		);
	};

	return (
		<DropdownMenu>
			<InputGroup className="facet-filter" aria-label={`${title} filter`}>
				<DropdownMenuTrigger
					ref={trigger}
					render={
						<InputGroupButton size="sm" className="facet-filter__trigger" />
					}
					data-selected={active}
					aria-label={active ? `${title}: ${summary}` : title}
					title={summary || undefined}
				>
					{active ? (
						<>
							<InputGroupText>{title}:</InputGroupText>
							<span className="facet-filter__label">
								{labels.slice(0, 2).join(", ")}
							</span>
							{labels.length > 2 && (
								<InputGroupText>+{labels.length - 2}</InputGroupText>
							)}
						</>
					) : (
						title
					)}
					<ChevronDown aria-hidden="true" data-icon="inline-end" />
				</DropdownMenuTrigger>
				{active && (
					<>
						<Separator
							orientation="vertical"
							className="facet-filter__separator"
							aria-hidden="true"
						/>
						<InputGroupButton
							size="icon-sm"
							aria-label={clearLabel}
							title={clearLabel}
							onClick={() => {
								trigger.current?.focus({ preventScroll: true });
								onChange([]);
							}}
						>
							<X aria-hidden="true" />
						</InputGroupButton>
					</>
				)}
			</InputGroup>
			<DropdownMenuContent className="facet-filter__menu" aria-label={title}>
				{options.map((option) => (
					<DropdownMenuCheckboxItem
						key={option.value}
						checked={chosen.has(option.value)}
						onCheckedChange={(on: boolean) => toggle(option.value, on)}
					>
						{option.icon === undefined ? null : (
							<span className="facet-filter__icon" aria-hidden="true">
								{option.icon}
							</span>
						)}
						{option.tone ? (
							<StatusBadge tone={option.tone}>{option.label}</StatusBadge>
						) : (
							<span className="facet-filter__label" title={option.label}>
								{option.label}
							</span>
						)}
						{counts === undefined ? null : (
							<span className="facet-filter__count">
								{COUNT.format(counts[option.value] ?? 0)}
							</span>
						)}
					</DropdownMenuCheckboxItem>
				))}
				{!active ? null : (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem onClick={() => onChange([])}>
							<X aria-hidden="true" />
							Clear selection
						</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
