<script lang="ts" module>
	import type {
		UsageSummaryPeriod as CoreUsageSummaryPeriod,
		UsageSummaryComparison,
		UsageSummaryLabels,
		UsageSummaryTile,
	} from "@senly/billing-core";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";
	import type { AnimatedNumberFormat } from "../portal/AnimatedNumber.svelte";

	export type { UsageSummaryComparison, UsageSummaryLabels, UsageSummaryTile };

	export type UsageSummaryPeriod = CoreUsageSummaryPeriod<RenderableNode>;

	export type UsageSummaryProps = {
		spend: number;
		planPrice?: number;
		/** Usage charges expected by period end; defaults to `spend` extrapolated over the period. */
		projectedUsage?: number;
		period: UsageSummaryPeriod;
		comparison?: UsageSummaryComparison;
		notes?: Partial<Record<UsageSummaryTile, RenderableNode>>;
		labels?: Partial<UsageSummaryLabels>;
		format?: AnimatedNumberFormat;
		locales?: string;
		class?: string;
	};
</script>

<script lang="ts">
	import {
		compareToPrevious,
		defaultUsageSummaryLabels,
		fill,
		periodProgress,
		plural,
		projectUsage,
		type UsageSummaryChange,
		usageSummaryFormats,
	} from "@senly/billing-core";

	import RenderNode from "../../internal/RenderNode.svelte";
	import { cn } from "@senly/ui/svelte";
	import AnimatedNumber from "../portal/AnimatedNumber.svelte";

	let {
		spend,
		planPrice,
		projectedUsage,
		period,
		comparison,
		notes,
		labels,
		format,
		locales,
		class: className,
	}: UsageSummaryProps = $props();

	const periodLabelId = $props.id();

	const copy = $derived({ ...defaultUsageSummaryLabels, ...labels });
	const formats = $derived(usageSummaryFormats(locales, format));

	const usage = $derived(projectedUsage ?? projectUsage(spend, period));
	const projected = $derived((planPrice ?? 0) + usage);
	const progress = $derived(periodProgress(period));

	const spendChange = $derived(
		compareToPrevious(spend, comparison?.spend, comparison, copy, formats.percent),
	);
	const billChange = $derived(
		compareToPrevious(projected, comparison?.bill, comparison, copy, formats.percent),
	);

	const projectedNote = $derived(
		notes?.projected ??
			(planPrice !== undefined
				? fill(copy.projectedBreakdown, {
						plan: formats.money.format(planPrice),
						usage: formats.money.format(usage),
					})
				: null),
	);
	const resets = $derived(period.resetsOn ? fill(copy.resets, { date: period.resetsOn }) : null);
	const customPeriodNote = $derived(notes?.period);
	const hasPeriodNote = $derived(
		customPeriodNote != null ? Boolean(customPeriodNote) : Boolean(period.label || resets),
	);

	const daysLeftUnit = $derived(
		plural(
			new Intl.PluralRules(locales),
			progress.daysLeft,
			copy.daysLeftOne,
			copy.daysLeftOther,
		),
	);
</script>

{#snippet compare(change: UsageSummaryChange | null)}
	{#if change}
		<dd class="senly-usage-summary__compare" data-direction={change.direction}
			><svg
				viewBox="0 0 12 12"
				width="12"
				height="12"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
				class="senly-usage-summary__compare-icon"
			>
				{#if change.direction === "flat"}
					<path d="M2.5 6h7" />
				{:else if change.direction === "up"}
					<path d="M3.5 8.5l5-5M4.5 3.5h4v4" />
				{:else}
					<path d="M3.5 3.5l5 5M8.5 4.5v4h-4" />
				{/if}
			</svg>{change.text}</dd
		>
	{/if}
{/snippet}

<div role="group" aria-label={copy.title} class={cn("senly-usage-summary", className)}>
	<dl class="senly-usage-summary__tiles">
		<div class="senly-usage-summary__tile" data-tile="spend">
			<dt class="senly-usage-summary__label">{copy.spend}</dt>
			<dd class="senly-usage-summary__value"><AnimatedNumber value={spend} {format} {locales} /></dd>
			{#if notes?.spend}
				<dd class="senly-usage-summary__note"><RenderNode node={notes.spend} /></dd>
			{/if}
			{@render compare(spendChange)}
		</div>

		<div class="senly-usage-summary__tile" data-tile="projected">
			<dt class="senly-usage-summary__label">{copy.projected}</dt>
			<dd class="senly-usage-summary__value">
				<AnimatedNumber value={projected} {format} {locales} />
			</dd>
			{#if projectedNote}
				<dd class="senly-usage-summary__note"><RenderNode node={projectedNote} /></dd>
			{/if}
			{@render compare(billChange)}
		</div>

		<div class="senly-usage-summary__tile" data-tile="period">
			<dt id={periodLabelId} class="senly-usage-summary__label">{copy.period}</dt>
			<dd class="senly-usage-summary__value"
				><AnimatedNumber value={progress.daysLeft} {locales} />{" "}<span
					class="senly-usage-summary__unit">{daysLeftUnit}</span
				></dd
			>
			<dd class="senly-usage-summary__progress">
				<div
					role="progressbar"
					aria-labelledby={periodLabelId}
					aria-valuemin={0}
					aria-valuemax={progress.totalDays}
					aria-valuenow={progress.elapsedDays}
					aria-valuetext={fill(copy.progress, {
						elapsed: progress.elapsedDays,
						total: progress.totalDays,
					})}
					class="senly-usage-summary__track"
				>
					<div
						class="senly-usage-summary__indicator"
						style:width={`${progress.elapsedRatio * 100}%`}
					></div>
				</div>
			</dd>
			{#if hasPeriodNote}
				<dd class="senly-usage-summary__note" data-split=""
					>{#if customPeriodNote != null}<RenderNode node={customPeriodNote} />{:else}{#if period.label}<span
								><RenderNode node={period.label} /></span
							>{/if}{#if resets}<span>{resets}</span>{/if}{/if}</dd
				>
			{/if}
		</div>
	</dl>
</div>
