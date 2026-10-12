<script lang="ts" module>
	import type {
		UsageBreakdownItem,
		UsageBreakdownLabels,
		UsageBreakdownPlan,
	} from "@senly/billing-core";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";
	import type { AnimatedNumberFormat } from "../portal/AnimatedNumber.svelte";

	export type { UsageBreakdownItem, UsageBreakdownLabels, UsageBreakdownPlan };

	export type UsageBreakdownProps = {
		items: UsageBreakdownItem[];
		period?: RenderableNode;
		/** Adds the plan's base price so the total reads like the coming invoice. */
		plan?: UsageBreakdownPlan;
		format?: AnimatedNumberFormat;
		locales?: string;
		labels?: Partial<UsageBreakdownLabels>;
		class?: string;
	};
</script>

<script lang="ts">
	import {
		breakdownRow,
		breakdownTotals,
		defaultUsageBreakdownLabels,
		fill,
		USAGE_BREAKDOWN_LABEL_COLUMNS,
		usageBreakdownFormats,
		usagePercent,
	} from "@senly/billing-core";

	import RenderNode from "../../internal/RenderNode.svelte";
	import { cn } from "../../ui/cn.js";
	import AnimatedNumber from "../portal/AnimatedNumber.svelte";

	let {
		items,
		period,
		plan,
		format,
		locales,
		labels,
		class: className,
	}: UsageBreakdownProps = $props();

	const headingId = $props.id();
	const periodId = `${headingId}-period`;

	const copy = $derived({ ...defaultUsageBreakdownLabels, ...labels });
	const formats = $derived(usageBreakdownFormats(locales, format));
	const rows = $derived(items.map(breakdownRow));
	const totals = $derived(breakdownTotals(rows, plan));
</script>

{#snippet money(value: number)}<AnimatedNumber {value} {format} {locales} />{/snippet}

{#snippet cellLabel(text: string)}<span class="senly-usage-breakdown__label" aria-hidden="true">{text}</span
	>{/snippet}

<section aria-labelledby={headingId} class={cn("senly-usage-breakdown", className)}>
	<header class="senly-usage-breakdown__header">
		<h2 id={headingId} class="senly-usage-breakdown__title">{copy.title}</h2>
		{#if period}
			<p id={periodId} class="senly-usage-breakdown__period"><RenderNode node={period} /></p>
		{/if}
	</header>

	{#if items.length === 0}
		<p class="senly-usage-breakdown__empty">{copy.empty}</p>
	{:else}
		<table
			class="senly-usage-breakdown__table"
			aria-labelledby={headingId}
			aria-describedby={period ? periodId : undefined}
		>
			<thead>
				<tr>
					<th scope="col">{copy.meter}</th>
					<th scope="col" class="senly-usage-breakdown__numeric">{copy.included}</th>
					<th scope="col" class="senly-usage-breakdown__numeric">{copy.used}</th>
					<th scope="col" class="senly-usage-breakdown__numeric">{copy.overage}</th>
					<th scope="col" class="senly-usage-breakdown__numeric">{copy.rate}</th>
					<th scope="col" class="senly-usage-breakdown__numeric">{copy.cost}</th>
				</tr>
			</thead>
			<tbody>
				{#each rows as { item, tone, overage, per, cost } (item.id)}
					<tr
						class="senly-usage-breakdown__row"
						data-tone={tone}
						data-overage={overage > 0 ? "" : undefined}
					>
						<th scope="row" class="senly-usage-breakdown__meter"
							><span class="senly-usage-breakdown__name">{item.name}</span><span
								class="senly-usage-breakdown__unit">{item.unit}</span
							></th
						>
						<td class="senly-usage-breakdown__numeric senly-usage-breakdown__included"
							>{@render cellLabel(copy.included)}{item.included === undefined
								? copy.noneIncluded
								: formats.numbers.format(item.included)}</td
						>
						<td class="senly-usage-breakdown__numeric senly-usage-breakdown__used"
							>{@render cellLabel(copy.used)}<span class="senly-usage-breakdown__value"
								><AnimatedNumber value={item.used} {locales} /></span
							>{#if item.included !== undefined}<span class="senly-usage-breakdown__percent"
									>{fill(copy.usedPercent, {
										percent: formats.numbers.format(usagePercent(item.used, item.included)),
									})}</span
								>{/if}</td
						>
						<td class="senly-usage-breakdown__numeric senly-usage-breakdown__overage"
							>{@render cellLabel(copy.overage)}<span class="senly-usage-breakdown__value"
								><AnimatedNumber value={overage} {locales} /></span
							></td
						>
						<td class="senly-usage-breakdown__numeric senly-usage-breakdown__rate"
							>{@render cellLabel(copy.rate)}<span class="senly-usage-breakdown__value"
								>{formats.rates.format(item.unitPrice)}{#if per !== 1}<span
										class="senly-usage-breakdown__per">{" / "}{formats.numbers.format(per)}</span
									>{/if}</span
							></td
						>
						<td class="senly-usage-breakdown__numeric senly-usage-breakdown__cost"
							>{@render cellLabel(copy.cost)}<span class="senly-usage-breakdown__value"
								>{@render money(cost)}</span
							></td
						>
					</tr>
				{/each}
			</tbody>
			<tfoot>
				{#if plan}
					<tr class="senly-usage-breakdown__sum">
						<th scope="row" colspan={USAGE_BREAKDOWN_LABEL_COLUMNS}>{copy.usageCharges}</th>
						<td class="senly-usage-breakdown__numeric">{@render money(totals.usageCharges)}</td>
					</tr>
					<tr class="senly-usage-breakdown__sum">
						<th scope="row" colspan={USAGE_BREAKDOWN_LABEL_COLUMNS}
							>{copy.basePrice}<span class="senly-usage-breakdown__plan">{" · "}{plan.name}</span></th
						>
						<td class="senly-usage-breakdown__numeric">{@render money(plan.price)}</td>
					</tr>
				{/if}
				<tr class="senly-usage-breakdown__sum senly-usage-breakdown__total">
					<th scope="row" colspan={USAGE_BREAKDOWN_LABEL_COLUMNS}
						>{plan ? copy.total : copy.usageCharges}</th
					>
					<td class="senly-usage-breakdown__numeric">{@render money(totals.total)}</td>
				</tr>
			</tfoot>
		</table>
	{/if}
</section>
