"use client";

import {
	hasYearlyPricing,
	planPrice,
	PRICING_TABLE_DEFAULTS,
	type PricingInterval,
	type PricingPlan as CorePricingPlan,
	pricingColumns,
	showsPricePeriod,
} from "@senly/billing-core";
import { cn } from "@senly/ui/react";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import type { ReactNode } from "react";
import { useState } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";

export type { PricingInterval };

export type PricingPlan = CorePricingPlan<ReactNode>;

export type PricingTableProps = {
	plans: PricingPlan[];
	interval?: PricingInterval;
	defaultInterval?: PricingInterval;
	onIntervalChange?: (interval: PricingInterval) => void;
	currentPlanId?: string;
	onSelect: (planId: string, interval: PricingInterval) => void;
	monthlyLabel?: ReactNode;
	yearlyLabel?: ReactNode;
	yearlyBadge?: ReactNode;
	intervalLabel?: string;
	ctaLabel?: string;
	currentPlanLabel?: string;
	perMonthLabel?: string;
	perYearLabel?: string;
	format?: AnimatedNumberFormat;
	locales?: string;
	className?: string;
};

export function PricingTable({
	plans,
	interval: intervalProp,
	defaultInterval = "monthly",
	onIntervalChange,
	currentPlanId,
	onSelect,
	monthlyLabel = PRICING_TABLE_DEFAULTS.monthlyLabel,
	yearlyLabel = PRICING_TABLE_DEFAULTS.yearlyLabel,
	yearlyBadge,
	intervalLabel = PRICING_TABLE_DEFAULTS.intervalLabel,
	ctaLabel = PRICING_TABLE_DEFAULTS.ctaLabel,
	currentPlanLabel = PRICING_TABLE_DEFAULTS.currentPlanLabel,
	perMonthLabel = PRICING_TABLE_DEFAULTS.perMonthLabel,
	perYearLabel = PRICING_TABLE_DEFAULTS.perYearLabel,
	format,
	locales,
	className,
}: PricingTableProps) {
	const [uncontrolled, setUncontrolled] =
		useState<PricingInterval>(defaultInterval);
	const interval = intervalProp ?? uncontrolled;
	const hasYearly = hasYearlyPricing(plans);

	const setInterval = (next: PricingInterval) => {
		if (next === interval) return;
		if (intervalProp === undefined) setUncontrolled(next);
		onIntervalChange?.(next);
	};

	return (
		<div
			className={cn("senly-pricing-table", className)}
			data-columns={pricingColumns(plans.length)}
		>
			{hasYearly ? (
				<div className="senly-pricing-table__toolbar">
					<div
						role="group"
						aria-label={intervalLabel}
						className="senly-pricing-table__intervals"
						data-interval={interval}
					>
						<span className="senly-pricing-table__thumb" aria-hidden="true" />
						<button
							type="button"
							className="senly-pricing-table__interval"
							aria-pressed={interval === "monthly"}
							onClick={() => setInterval("monthly")}
						>
							{monthlyLabel}
						</button>
						<button
							type="button"
							className="senly-pricing-table__interval"
							aria-pressed={interval === "yearly"}
							onClick={() => setInterval("yearly")}
						>
							{yearlyLabel}
							{yearlyBadge ? (
								<span className="senly-pricing-table__saving">
									{yearlyBadge}
								</span>
							) : null}
						</button>
					</div>
				</div>
			) : null}
			<ul className="senly-pricing-table__grid">
				{plans.map((plan) => {
					const price = planPrice(plan, interval);
					const { yearly } = price;
					const isCurrent = plan.id === currentPlanId;
					return (
						<li
							key={plan.id}
							className="senly-pricing-table__plan"
							data-highlighted={plan.highlighted ? "" : undefined}
							data-current={isCurrent ? "" : undefined}
						>
							<div className="senly-pricing-table__header">
								<div className="senly-pricing-table__title-row">
									<h3 className="senly-pricing-table__name">{plan.name}</h3>
									{plan.badge ? (
										<Badge
											variant={plan.highlighted ? "default" : "secondary"}
											className="senly-pricing-table__badge"
										>
											{plan.badge}
										</Badge>
									) : null}
								</div>
								{plan.description ? (
									<p className="senly-pricing-table__description">
										{plan.description}
									</p>
								) : null}
							</div>
							<div className="senly-pricing-table__price">
								{price.kind === "number" ? (
									<p className="senly-pricing-table__price-line" data-active="">
										<AnimatedNumber
											className="senly-pricing-table__amount"
											value={price.value}
											format={format}
											locales={locales}
										/>
										<span className="senly-pricing-table__periods">
											<span
												className="senly-pricing-table__period"
												data-active={yearly ? undefined : ""}
												aria-hidden={yearly ? true : undefined}
											>
												{perMonthLabel}
											</span>
											{price.hasYearly ? (
												<span
													className="senly-pricing-table__period"
													data-active={yearly ? "" : undefined}
													aria-hidden={yearly ? undefined : true}
												>
													{perYearLabel}
												</span>
											) : null}
										</span>
									</p>
								) : (
									<>
										<PriceLine
											active={!yearly}
											amount={price.monthly}
											period={perMonthLabel}
										/>
										{price.yearlyAmount != null ? (
											<PriceLine
												active={yearly}
												amount={price.yearlyAmount}
												period={perYearLabel}
											/>
										) : null}
									</>
								)}
							</div>
							{plan.features.length > 0 ? (
								<ul className="senly-pricing-table__features">
									{plan.features.map((feature) => (
										<li key={feature} className="senly-pricing-table__feature">
											<CheckIcon />
											<span>{feature}</span>
										</li>
									))}
								</ul>
							) : null}
							{isCurrent ? (
								<span className="senly-pricing-table__current">
									{currentPlanLabel}
								</span>
							) : (
								<Button
									className="senly-pricing-table__cta"
									variant={plan.highlighted ? "default" : "outline"}
									onClick={() =>
										onSelect(plan.id, yearly ? "yearly" : "monthly")
									}
								>
									{plan.ctaLabel ?? ctaLabel}
								</Button>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}

function PriceLine({
	active,
	amount,
	period,
}: {
	active: boolean;
	amount: ReactNode;
	period: ReactNode;
}) {
	return (
		<p
			className="senly-pricing-table__price-line"
			data-active={active ? "" : undefined}
			aria-hidden={active ? undefined : true}
		>
			<span className="senly-pricing-table__amount">{amount}</span>
			{showsPricePeriod(amount) ? (
				<span className="senly-pricing-table__period">{period}</span>
			) : null}
		</p>
	);
}

function CheckIcon() {
	return (
		<svg
			className="senly-pricing-table__check"
			viewBox="0 0 20 20"
			width="20"
			height="20"
			fill="none"
			aria-hidden="true"
		>
			<path
				d="M5.5 10.5 8.5 13.5 14.5 6.5"
				stroke="currentColor"
				strokeWidth="1.75"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}
