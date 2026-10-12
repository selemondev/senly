"use client";

import {
	breakdownRow,
	breakdownTotals,
	defaultUsageBreakdownLabels,
	fill,
	USAGE_BREAKDOWN_LABEL_COLUMNS,
	type UsageBreakdownItem,
	type UsageBreakdownLabels,
	type UsageBreakdownPlan,
	usageBreakdownFormats,
	usagePercent,
} from "@senly/billing-core";
import { cn } from "@senly/ui";
import type { ReactNode } from "react";
import { useId, useMemo } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";

export type { UsageBreakdownItem, UsageBreakdownLabels, UsageBreakdownPlan };

export type UsageBreakdownProps = {
	items: UsageBreakdownItem[];
	period?: ReactNode;
	/** Adds the plan's base price so the total reads like the coming invoice. */
	plan?: UsageBreakdownPlan;
	format?: AnimatedNumberFormat;
	locales?: string;
	labels?: Partial<UsageBreakdownLabels>;
	className?: string;
};

export function UsageBreakdown({
	items,
	period,
	plan,
	format,
	locales,
	labels,
	className,
}: UsageBreakdownProps) {
	const copy = { ...defaultUsageBreakdownLabels, ...labels };
	const headingId = useId();
	const periodId = useId();
	const { numbers, rates } = useMemo(
		() => usageBreakdownFormats(locales, format),
		[locales, format],
	);
	const money = (value: number) => (
		<AnimatedNumber value={value} format={format} locales={locales} />
	);

	const rows = items.map(breakdownRow);
	const { usageCharges, total } = breakdownTotals(rows, plan);

	return (
		<section
			aria-labelledby={headingId}
			className={cn("senly-usage-breakdown", className)}
		>
			<header className="senly-usage-breakdown__header">
				<h2 id={headingId} className="senly-usage-breakdown__title">
					{copy.title}
				</h2>
				{period ? (
					<p id={periodId} className="senly-usage-breakdown__period">
						{period}
					</p>
				) : null}
			</header>

			{items.length === 0 ? (
				<p className="senly-usage-breakdown__empty">{copy.empty}</p>
			) : (
				<table
					className="senly-usage-breakdown__table"
					aria-labelledby={headingId}
					aria-describedby={period ? periodId : undefined}
				>
					<thead>
						<tr>
							<th scope="col">{copy.meter}</th>
							<th scope="col" className="senly-usage-breakdown__numeric">
								{copy.included}
							</th>
							<th scope="col" className="senly-usage-breakdown__numeric">
								{copy.used}
							</th>
							<th scope="col" className="senly-usage-breakdown__numeric">
								{copy.overage}
							</th>
							<th scope="col" className="senly-usage-breakdown__numeric">
								{copy.rate}
							</th>
							<th scope="col" className="senly-usage-breakdown__numeric">
								{copy.cost}
							</th>
						</tr>
					</thead>
					<tbody>
						{rows.map(({ item, tone, overage, per, cost }) => (
							<tr
								key={item.id}
								className="senly-usage-breakdown__row"
								data-tone={tone}
								data-overage={overage > 0 ? "" : undefined}
							>
								<th scope="row" className="senly-usage-breakdown__meter">
									<span className="senly-usage-breakdown__name">
										{item.name}
									</span>
									<span className="senly-usage-breakdown__unit">
										{item.unit}
									</span>
								</th>
								<td className="senly-usage-breakdown__numeric senly-usage-breakdown__included">
									<CellLabel>{copy.included}</CellLabel>
									{item.included === undefined
										? copy.noneIncluded
										: numbers.format(item.included)}
								</td>
								<td className="senly-usage-breakdown__numeric senly-usage-breakdown__used">
									<CellLabel>{copy.used}</CellLabel>
									<span className="senly-usage-breakdown__value">
										<AnimatedNumber value={item.used} locales={locales} />
									</span>
									{item.included !== undefined ? (
										<span className="senly-usage-breakdown__percent">
											{fill(copy.usedPercent, {
												percent: numbers.format(
													usagePercent(item.used, item.included),
												),
											})}
										</span>
									) : null}
								</td>
								<td className="senly-usage-breakdown__numeric senly-usage-breakdown__overage">
									<CellLabel>{copy.overage}</CellLabel>
									<span className="senly-usage-breakdown__value">
										<AnimatedNumber value={overage} locales={locales} />
									</span>
								</td>
								<td className="senly-usage-breakdown__numeric senly-usage-breakdown__rate">
									<CellLabel>{copy.rate}</CellLabel>
									<span className="senly-usage-breakdown__value">
										{rates.format(item.unitPrice)}
										{per !== 1 ? (
											<span className="senly-usage-breakdown__per">
												{" / "}
												{numbers.format(per)}
											</span>
										) : null}
									</span>
								</td>
								<td className="senly-usage-breakdown__numeric senly-usage-breakdown__cost">
									<CellLabel>{copy.cost}</CellLabel>
									<span className="senly-usage-breakdown__value">
										{money(cost)}
									</span>
								</td>
							</tr>
						))}
					</tbody>
					<tfoot>
						{plan ? (
							<>
								<tr className="senly-usage-breakdown__sum">
									<th scope="row" colSpan={USAGE_BREAKDOWN_LABEL_COLUMNS}>
										{copy.usageCharges}
									</th>
									<td className="senly-usage-breakdown__numeric">
										{money(usageCharges)}
									</td>
								</tr>
								<tr className="senly-usage-breakdown__sum">
									<th scope="row" colSpan={USAGE_BREAKDOWN_LABEL_COLUMNS}>
										{copy.basePrice}
										<span className="senly-usage-breakdown__plan">
											{" · "}
											{plan.name}
										</span>
									</th>
									<td className="senly-usage-breakdown__numeric">
										{money(plan.price)}
									</td>
								</tr>
							</>
						) : null}
						<tr className="senly-usage-breakdown__sum senly-usage-breakdown__total">
							<th scope="row" colSpan={USAGE_BREAKDOWN_LABEL_COLUMNS}>
								{plan ? copy.total : copy.usageCharges}
							</th>
							<td className="senly-usage-breakdown__numeric">{money(total)}</td>
						</tr>
					</tfoot>
				</table>
			)}
		</section>
	);
}

function CellLabel({ children }: { children: ReactNode }) {
	return (
		<span className="senly-usage-breakdown__label" aria-hidden="true">
			{children}
		</span>
	);
}
