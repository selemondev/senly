<script setup lang="ts">
import {
	type AnimatedNumberFormat,
	compareToPrevious,
	defaultUsageSummaryLabels,
	fill,
	periodProgress,
	plural,
	projectUsage,
	type UsageSummaryComparison,
	usageSummaryFormats,
	type UsageSummaryLabels,
	type UsageSummaryPeriod as CoreUsageSummaryPeriod,
	type UsageSummaryTile,
} from "@senly/billing-core";
import { computed, useId, type VNodeChild } from "vue";

import RenderNode from "../../internal/RenderNode";
import AnimatedNumber from "../portal/AnimatedNumber.vue";

export type UsageSummaryPeriod = CoreUsageSummaryPeriod<VNodeChild>;

export type UsageSummaryProps = {
	spend: number;
	planPrice?: number;
	/** Usage charges expected by period end; defaults to `spend` extrapolated over the period. */
	projectedUsage?: number;
	period: UsageSummaryPeriod;
	comparison?: UsageSummaryComparison;
	notes?: Partial<Record<UsageSummaryTile, VNodeChild>>;
	labels?: Partial<UsageSummaryLabels>;
	format?: AnimatedNumberFormat;
	locales?: string;
};

const props = defineProps<UsageSummaryProps>();

const copy = computed(() => ({
	...defaultUsageSummaryLabels,
	...props.labels,
}));
const periodLabelId = useId();
const formats = computed(() =>
	usageSummaryFormats(props.locales, props.format),
);
const usage = computed(
	() => props.projectedUsage ?? projectUsage(props.spend, props.period),
);
const projected = computed(() => (props.planPrice ?? 0) + usage.value);
const progress = computed(() => periodProgress(props.period));
const tiles = computed(() => [
	{
		tile: "spend" as const,
		label: copy.value.spend,
		value: props.spend,
		note: props.notes?.spend,
		change: compareToPrevious(
			props.spend,
			props.comparison?.spend,
			props.comparison,
			copy.value,
			formats.value.percent,
		),
	},
	{
		tile: "projected" as const,
		label: copy.value.projected,
		value: projected.value,
		note:
			props.notes?.projected ??
			(props.planPrice !== undefined
				? fill(copy.value.projectedBreakdown, {
						plan: formats.value.money.format(props.planPrice),
						usage: formats.value.money.format(usage.value),
					})
				: null),
		change: compareToPrevious(
			projected.value,
			props.comparison?.bill,
			props.comparison,
			copy.value,
			formats.value.percent,
		),
	},
]);
const resets = computed(() =>
	props.period.resetsOn
		? fill(copy.value.resets, { date: props.period.resetsOn })
		: null,
);
const daysLeftUnit = computed(() =>
	plural(
		new Intl.PluralRules(props.locales),
		progress.value.daysLeft,
		copy.value.daysLeftOne,
		copy.value.daysLeftOther,
	),
);
</script>

<template>
	<div role="group" :aria-label="copy.title" class="senly-usage-summary">
		<dl class="senly-usage-summary__tiles">
			<div
				v-for="item in tiles"
				:key="item.tile"
				class="senly-usage-summary__tile"
				:data-tile="item.tile"
			>
				<dt class="senly-usage-summary__label">{{ item.label }}</dt>
				<dd class="senly-usage-summary__value">
					<AnimatedNumber
						:value="item.value"
						:format="format"
						:locales="locales"
					/>
				</dd>
				<dd v-if="item.note" class="senly-usage-summary__note">
					<RenderNode :node="item.note" />
				</dd>
				<dd
					v-if="item.change"
					class="senly-usage-summary__compare"
					:data-direction="item.change.direction"
				>
					<svg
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
						<path v-if="item.change.direction === 'flat'" d="M2.5 6h7" />
						<path
							v-else-if="item.change.direction === 'up'"
							d="M3.5 8.5l5-5M4.5 3.5h4v4"
						/>
						<path v-else d="M3.5 3.5l5 5M8.5 4.5v4h-4" /></svg
					>{{ item.change.text }}
				</dd>
			</div>

			<div class="senly-usage-summary__tile" data-tile="period">
				<dt :id="periodLabelId" class="senly-usage-summary__label">
					{{ copy.period }}
				</dt>
				<dd class="senly-usage-summary__value">
					<AnimatedNumber :value="progress.daysLeft" :locales="locales" />{{
						" "
					}}<span class="senly-usage-summary__unit">{{ daysLeftUnit }}</span>
				</dd>
				<dd class="senly-usage-summary__progress">
					<div
						role="progressbar"
						:aria-labelledby="periodLabelId"
						aria-valuemin="0"
						:aria-valuemax="progress.totalDays"
						:aria-valuenow="progress.elapsedDays"
						:aria-valuetext="
							fill(copy.progress, {
								elapsed: progress.elapsedDays,
								total: progress.totalDays,
							})
						"
						class="senly-usage-summary__track"
					>
						<div
							class="senly-usage-summary__indicator"
							:style="{ width: `${progress.elapsedRatio * 100}%` }"
						/>
					</div>
				</dd>
				<dd
					v-if="notes?.period != null ? notes.period : period.label || resets"
					class="senly-usage-summary__note"
					data-split=""
				>
					<RenderNode v-if="notes?.period != null" :node="notes.period" />
					<template v-else>
						<span v-if="period.label"><RenderNode :node="period.label" /></span>
						<span v-if="resets">{{ resets }}</span>
					</template>
				</dd>
			</div>
		</dl>
	</div>
</template>
