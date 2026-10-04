"use client";

import { cn } from "@senly/ui";
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import type { ReactNode } from "react";
import { useState } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";

export type PricingInterval = "monthly" | "yearly";

export type PricingPlan = {
	id: string;
	name: string;
	description?: string;
	price: { monthly: ReactNode | number; yearly?: ReactNode | number };
	features: string[];
	badge?: string;
	highlighted?: boolean;
	ctaLabel?: string;
};

export type PricingTableProps = {
	plans: PricingPlan[];
	interval?: PricingInterval;
	defaultInterval?: PricingInterval;
	onIntervalChange?: (interval: PricingInterval) => void;
	currentPlanId?: string;
	onSelect: (planId: string, interval: PricingInterval) => void;
	monthlyLabel?: ReactNode;
	yearlyLabel?: ReactNode;
	/** Short note beside the yearly option, such as "2 months free". */
	yearlyBadge?: ReactNode;
	intervalLabel?: string;
	ctaLabel?: string;
	currentPlanLabel?: string;
	perMonthLabel?: string;
	perYearLabel?: string;
	/** Number format for numeric prices. */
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
	monthlyLabel = "Monthly",
	yearlyLabel = "Yearly",
	yearlyBadge,
	intervalLabel = "Billing interval",
	ctaLabel = "Get started",
	currentPlanLabel = "Current plan",
	perMonthLabel = "/ month",
	perYearLabel = "/ year",
	format,
	locales,
	className,
}: PricingTableProps) {
	const [uncontrolled, setUncontrolled] =
		useState<PricingInterval>(defaultInterval);
	const interval = intervalProp ?? uncontrolled;
	const hasYearly = plans.some((plan) => plan.price.yearly != null);

	const setInterval = (next: PricingInterval) => {
		if (next === interval) return;
		if (intervalProp === undefined) setUncontrolled(next);
		onIntervalChange?.(next);
	};

	return (
		<div
			className={cn("senly-pricing-table", className)}
			data-columns={Math.min(Math.max(plans.length, 1), 3)}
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
					const yearly = interval === "yearly" && plan.price.yearly != null;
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
								{typeof plan.price.monthly === "number" &&
								(plan.price.yearly == null ||
									typeof plan.price.yearly === "number") ? (
									<p className="senly-pricing-table__price-line" data-active="">
										<AnimatedNumber
											className="senly-pricing-table__amount"
											value={
												yearly && typeof plan.price.yearly === "number"
													? plan.price.yearly
													: plan.price.monthly
											}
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
											{plan.price.yearly != null ? (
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
											amount={plan.price.monthly}
											period={perMonthLabel}
										/>
										{plan.price.yearly != null ? (
											<PriceLine
												active={yearly}
												amount={plan.price.yearly}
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
							<Button
								className="senly-pricing-table__cta"
								variant={plan.highlighted && !isCurrent ? "default" : "outline"}
								disabled={isCurrent}
								onClick={() => onSelect(plan.id, yearly ? "yearly" : "monthly")}
							>
								{isCurrent ? currentPlanLabel : (plan.ctaLabel ?? ctaLabel)}
							</Button>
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
			<span className="senly-pricing-table__period">{period}</span>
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
