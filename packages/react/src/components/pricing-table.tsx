"use client";

import { cn } from "@senly/ui";
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Switch } from "@senly/ui/switch";
import type { ReactNode } from "react";
import { useId, useState } from "react";

export type PricingInterval = "monthly" | "yearly";

export type PricingPlan = {
	id: string;
	name: string;
	description?: string;
	price: { monthly: ReactNode; yearly?: ReactNode };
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
	yearlyLabel?: ReactNode;
	ctaLabel?: string;
	currentPlanLabel?: string;
	perMonthLabel?: string;
	perYearLabel?: string;
	className?: string;
};

export function PricingTable({
	plans,
	interval: intervalProp,
	defaultInterval = "monthly",
	onIntervalChange,
	currentPlanId,
	onSelect,
	yearlyLabel = "Billed yearly",
	ctaLabel = "Get started",
	currentPlanLabel = "Current plan",
	perMonthLabel = "/ month",
	perYearLabel = "/ year",
	className,
}: PricingTableProps) {
	const [uncontrolled, setUncontrolled] =
		useState<PricingInterval>(defaultInterval);
	const interval = intervalProp ?? uncontrolled;
	const hasYearly = plans.some((plan) => plan.price.yearly != null);
	const switchId = useId();

	const setInterval = (next: PricingInterval) => {
		if (intervalProp === undefined) setUncontrolled(next);
		onIntervalChange?.(next);
	};

	return (
		<div className={cn("senly-pricing-table", className)}>
			{hasYearly ? (
				<div className="senly-pricing-table__toolbar">
					<Switch
						id={switchId}
						aria-labelledby={`${switchId}-label`}
						checked={interval === "yearly"}
						onCheckedChange={(checked) =>
							setInterval(checked ? "yearly" : "monthly")
						}
					/>
					<label
						id={`${switchId}-label`}
						htmlFor={switchId}
						className="senly-pricing-table__toggle"
					>
						{yearlyLabel}
					</label>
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
							<p className="senly-pricing-table__price">
								<span className="senly-pricing-table__amount">
									{yearly ? plan.price.yearly : plan.price.monthly}
								</span>
								<span className="senly-pricing-table__period">
									{yearly ? perYearLabel : perMonthLabel}
								</span>
							</p>
							<Button
								className="senly-pricing-table__cta"
								variant={plan.highlighted && !isCurrent ? "default" : "outline"}
								disabled={isCurrent}
								onClick={() => onSelect(plan.id, yearly ? "yearly" : "monthly")}
							>
								{isCurrent ? currentPlanLabel : (plan.ctaLabel ?? ctaLabel)}
							</Button>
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
						</li>
					);
				})}
			</ul>
		</div>
	);
}

function CheckIcon() {
	return (
		<svg
			className="senly-pricing-table__check"
			viewBox="0 0 16 16"
			width="16"
			height="16"
			fill="none"
			aria-hidden="true"
		>
			<path
				d="M3.5 8.5 6.5 11.5 12.5 4.5"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}
