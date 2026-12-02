import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { CirclePlus } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import "./data-table.css";

export type FacetOption = {
	value: string;
	label: string;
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

const SHOWN_VALUES_MAX = 2;

export const FacetFilter = ({
	title,
	options,
	counts,
	selected,
	onChange,
}: FacetFilterProps): ReactElement => {
	const chosen = new Set(selected);
	const picked = options.filter((option) => chosen.has(option.value));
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
			<DropdownMenuTrigger
				render={<Button variant="outline" className="facet-filter" />}
			>
				<CirclePlus aria-hidden="true" data-icon="inline-start" />
				{title}
				{picked.length === 0 ? null : (
					<span className="facet-filter__picked">
						<span className="facet-filter__divider" aria-hidden="true" />
						<Badge
							variant="secondary"
							className="facet-filter__total"
							data-values={picked.length <= SHOWN_VALUES_MAX ? "" : undefined}
						>
							{COUNT.format(picked.length)}
							<span className="facet-filter__total-word"> selected</span>
						</Badge>
						{picked.length > SHOWN_VALUES_MAX ? null : (
							<span className="facet-filter__values">
								{picked.map((option) => (
									<Badge key={option.value} variant="secondary">
										{option.label}
									</Badge>
								))}
							</span>
						)}
					</span>
				)}
			</DropdownMenuTrigger>
			<DropdownMenuContent className="facet-filter__menu">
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
						<span className="facet-filter__label">{option.label}</span>
						{counts === undefined ? null : (
							<span className="facet-filter__count">
								{COUNT.format(counts[option.value] ?? 0)}
							</span>
						)}
					</DropdownMenuCheckboxItem>
				))}
				{picked.length === 0 ? null : (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							className="facet-filter__clear"
							onClick={() => onChange([])}
						>
							Clear filters
						</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
