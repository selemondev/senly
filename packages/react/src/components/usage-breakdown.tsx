"use client";

import { cn } from "@senly/ui";
import type { ReactNode } from "react";
import { useId, useMemo } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";
import { fill } from "./internal/template";
import { usagePercent, usageRatio, usageTone } from "./internal/usage";

export type UsageBreakdownItem = {
	id: string;
	name: string;
	/** Unit the meter counts in, shown under its name, e.g. "calls". */
	unit: string;
	used: number;
	/** Quantity the plan includes before overage is billed; omit for pay-as-you-go meters. */
	included?: number;
	/** Price of `per` units of overage. */
	unitPrice: number;
	/** Units the price covers, e.g. 1000 for a price per 1,000 calls; cost is prorated. Defaults to 1. */
	per?: number;
};

export type UsageBreakdownPlan = {
	name: string;
	/** Base price of the plan for the period. */
	price: number;
};

export type UsageBreakdownLabels = {
	title: string;
	meter: string;
	included: string;
	used: string;
	overage: string;
	rate: string;
	cost: string;
	usageCharges: string;
	basePrice: string;
	total: string;
	empty: string;
	/** Shown as the included quantity of a pay-as-you-go meter. */
	noneIncluded: string;
	/** Share of the included quantity used; `{percent}` is replaced with the number. */
	usedPercent: string;
};

const defaultLabels: UsageBreakdownLabels = {
	title: "Usage breakdown",
	meter: "Meter",
	included: "Included",
	used: "Used",
	overage: "Overage",
	rate: "Rate",
	cost: "Cost",
	usageCharges: "Usage charges",
	basePrice: "Base price",
	total: "Estimated total",
	empty: "No usage this period.",
	noneIncluded: "None",
	usedPercent: "{percent}% used",
};

export type UsageBreakdownProps = {
	items: UsageBreakdownItem[];
	/** Billing period the charges cover, e.g. "Oct 1 to Oct 31". */
	period?: ReactNode;
	/** Adds the plan's base price so the total reads like the coming invoice. */
	plan?: UsageBreakdownPlan;
	/** Number format for money; amounts roll when they change. */
	format?: AnimatedNumberFormat;
	locales?: string;
	labels?: Partial<UsageBreakdownLabels>;
	className?: string;
};

function breakdownRow(item: UsageBreakdownItem) {
	const overage = Math.max(0, item.used - (item.included ?? 0));
	const per = item.per ?? 1;
	return {
		item,
		// Pay-as-you-go meters have nothing to run out of, so they stay neutral.
		tone:
			item.included === undefined
				? "default"
				: usageTone(usageRatio(item.used, item.included)),
		overage,
		per,
		cost: (overage / per) * item.unitPrice,
	};
}

export function UsageBreakdown({
	items,
	period,
	plan,
	format,
	locales,
	labels,
	className,
}: UsageBreakdownProps) {
	const copy = { ...defaultLabels, ...labels };
	const headingId = useId();
	const periodId = useId();
	const numbers = useMemo(() => new Intl.NumberFormat(locales), [locales]);
	// Rates are often fractions of the money format's precision, so keep cents unless the rate is whole.
	const rates = useMemo(
		() =>
			new Intl.NumberFormat(locales, {
				...format,
				minimumFractionDigits: 2,
				maximumFractionDigits: Math.max(2, format?.maximumFractionDigits ?? 2),
				trailingZeroDisplay: "stripIfInteger",
			}),
		[locales, format],
	);
	const money = (value: number) => (
		<AnimatedNumber value={value} format={format} locales={locales} />
	);

	const rows = items.map(breakdownRow);
	const usageCharges = rows.reduce((sum, row) => sum + row.cost, 0);
	const total = usageCharges + (plan?.price ?? 0);
	const labelColumns = 5;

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
									<th scope="row" colSpan={labelColumns}>
										{copy.usageCharges}
									</th>
									<td className="senly-usage-breakdown__numeric">
										{money(usageCharges)}
									</td>
								</tr>
								<tr className="senly-usage-breakdown__sum">
									<th scope="row" colSpan={labelColumns}>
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
							<th scope="row" colSpan={labelColumns}>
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

/** The column name repeated inside the cell, shown only when rows stack in a narrow container. */
function CellLabel({ children }: { children: ReactNode }) {
	return (
		<span className="senly-usage-breakdown__label" aria-hidden="true">
			{children}
		</span>
	);
}
