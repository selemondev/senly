<script lang="ts" module>
	import type {
		PricingInterval,
		PricingPlan as CorePricingPlan,
	} from "@senly/billing-core";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";
	import type { AnimatedNumberFormat } from "../portal/AnimatedNumber.svelte";

	export type { PricingInterval };

	export type PricingPlan = CorePricingPlan<RenderableNode>;

	export type PricingTableProps = {
		plans: PricingPlan[];
		interval?: PricingInterval;
		defaultInterval?: PricingInterval;
		onIntervalChange?: (interval: PricingInterval) => void;
		currentPlanId?: string;
		onSelect: (planId: string, interval: PricingInterval) => void;
		monthlyLabel?: RenderableNode;
		yearlyLabel?: RenderableNode;
		yearlyBadge?: RenderableNode;
		intervalLabel?: string;
		ctaLabel?: string;
		currentPlanLabel?: string;
		perMonthLabel?: string;
		perYearLabel?: string;
		format?: AnimatedNumberFormat;
		locales?: string;
		class?: string;
	};
</script>

<script lang="ts">
	import {
		hasYearlyPricing,
		planPrice,
		PRICING_TABLE_DEFAULTS,
		pricingColumns,
		showsPricePeriod,
	} from "@senly/billing-core";

	import RenderNode from "../../internal/RenderNode.svelte";
	import { Badge } from "@senly/ui/svelte/badge";
	import { Button } from "@senly/ui/svelte/button";
	import { cn } from "@senly/ui/svelte";
	import AnimatedNumber from "../portal/AnimatedNumber.svelte";

	let {
		plans,
		defaultInterval = "monthly",
		interval = $bindable(defaultInterval),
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
		class: className,
	}: PricingTableProps = $props();

	const hasYearly = $derived(hasYearlyPricing(plans));

	function setInterval(next: PricingInterval) {
		if (next === interval) return;
		interval = next;
		onIntervalChange?.(next);
	}
</script>

{#snippet priceLine(active: boolean, amount: RenderableNode, period: string)}
	<p
		class="senly-pricing-table__price-line"
		data-active={active ? "" : undefined}
		aria-hidden={active ? undefined : "true"}
	>
		<span class="senly-pricing-table__amount"><RenderNode node={amount} /></span>
		{#if showsPricePeriod(amount)}
			<span class="senly-pricing-table__period">{period}</span>
		{/if}
	</p>
{/snippet}

<div
	class={cn("senly-pricing-table", className)}
	data-columns={pricingColumns(plans.length)}
>
	{#if hasYearly}
		<div class="senly-pricing-table__toolbar">
			<div
				role="group"
				aria-label={intervalLabel}
				class="senly-pricing-table__intervals"
				data-interval={interval}
			>
				<span class="senly-pricing-table__thumb" aria-hidden="true"></span>
				<button
					type="button"
					class="senly-pricing-table__interval"
					aria-pressed={interval === "monthly"}
					onclick={() => setInterval("monthly")}><RenderNode node={monthlyLabel} /></button
				>
				<button
					type="button"
					class="senly-pricing-table__interval"
					aria-pressed={interval === "yearly"}
					onclick={() => setInterval("yearly")}
					><RenderNode node={yearlyLabel} />{#if yearlyBadge}<span
							class="senly-pricing-table__saving"><RenderNode node={yearlyBadge} /></span
						>{/if}</button
				>
			</div>
		</div>
	{/if}
	<ul class="senly-pricing-table__grid">
		{#each plans as plan (plan.id)}
			{const price = $derived(planPrice(plan, interval))}
			{const yearly = $derived(price.yearly)}
			{const isCurrent = $derived(plan.id === currentPlanId)}
			<li
				class="senly-pricing-table__plan"
				data-highlighted={plan.highlighted ? "" : undefined}
				data-current={isCurrent ? "" : undefined}
			>
				<div class="senly-pricing-table__header">
					<div class="senly-pricing-table__title-row">
						<h3 class="senly-pricing-table__name">{plan.name}</h3>
						{#if plan.badge}
							<Badge
								variant={plan.highlighted ? "default" : "secondary"}
								class="senly-pricing-table__badge">{plan.badge}</Badge
							>
						{/if}
					</div>
					{#if plan.description}
						<p class="senly-pricing-table__description">{plan.description}</p>
					{/if}
				</div>
				<div class="senly-pricing-table__price">
					{#if price.kind === "number"}
						<p class="senly-pricing-table__price-line" data-active="">
							<AnimatedNumber
								class="senly-pricing-table__amount"
								value={price.value}
								{format}
								{locales}
							/>
							<span class="senly-pricing-table__periods">
								<span
									class="senly-pricing-table__period"
									data-active={yearly ? undefined : ""}
									aria-hidden={yearly ? "true" : undefined}>{perMonthLabel}</span
								>
								{#if price.hasYearly}
									<span
										class="senly-pricing-table__period"
										data-active={yearly ? "" : undefined}
										aria-hidden={yearly ? undefined : "true"}>{perYearLabel}</span
									>
								{/if}
							</span>
						</p>
					{:else}
						{@render priceLine(!yearly, price.monthly, perMonthLabel)}
						{#if price.yearlyAmount != null}
							{@render priceLine(yearly, price.yearlyAmount, perYearLabel)}
						{/if}
					{/if}
				</div>
				{#if plan.features.length > 0}
					<ul class="senly-pricing-table__features">
						{#each plan.features as feature (feature)}
							<li class="senly-pricing-table__feature">
								<svg
									class="senly-pricing-table__check"
									viewBox="0 0 20 20"
									width="20"
									height="20"
									fill="none"
									aria-hidden="true"
								>
									<path
										d="M5.5 10.5 8.5 13.5 14.5 6.5"
										stroke="currentColor"
										stroke-width="1.75"
										stroke-linecap="round"
										stroke-linejoin="round"
									/>
								</svg>
								<span>{feature}</span>
							</li>
						{/each}
					</ul>
				{/if}
				{#if isCurrent}
					<span class="senly-pricing-table__current">{currentPlanLabel}</span>
				{:else}
					<Button
						class="senly-pricing-table__cta"
						variant={plan.highlighted ? "default" : "outline"}
						onclick={() => onSelect(plan.id, yearly ? "yearly" : "monthly")}
						>{plan.ctaLabel ?? ctaLabel}</Button
					>
				{/if}
			</li>
		{/each}
	</ul>
</div>
