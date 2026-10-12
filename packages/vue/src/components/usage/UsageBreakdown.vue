<script setup lang="ts">
import {
	type AnimatedNumberFormat,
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
import { computed, useId, type VNodeChild } from "vue";

import RenderNode from "../../internal/RenderNode";
import AnimatedNumber from "../portal/AnimatedNumber.vue";

export type UsageBreakdownProps = {
	items: UsageBreakdownItem[];
	period?: VNodeChild;
	/** Adds the plan's base price so the total reads like the coming invoice. */
	plan?: UsageBreakdownPlan;
	format?: AnimatedNumberFormat;
	locales?: string;
	labels?: Partial<UsageBreakdownLabels>;
};

const props = withDefaults(defineProps<UsageBreakdownProps>(), {
	period: undefined,
});

const copy = computed(() => ({
	...defaultUsageBreakdownLabels,
	...props.labels,
}));
const headingId = useId();
const periodId = useId();
const formats = computed(() =>
	usageBreakdownFormats(props.locales, props.format),
);
const rows = computed(() => props.items.map(breakdownRow));
const totals = computed(() => breakdownTotals(rows.value, props.plan));
</script>

<template>
	<section :aria-labelledby="headingId" class="senly-usage-breakdown">
		<header class="senly-usage-breakdown__header">
			<h2 :id="headingId" class="senly-usage-breakdown__title">
				{{ copy.title }}
			</h2>
			<p v-if="period" :id="periodId" class="senly-usage-breakdown__period">
				<RenderNode :node="period" />
			</p>
		</header>

		<p v-if="items.length === 0" class="senly-usage-breakdown__empty">
			{{ copy.empty }}
		</p>
		<table
			v-else
			class="senly-usage-breakdown__table"
			:aria-labelledby="headingId"
			:aria-describedby="period ? periodId : undefined"
		>
			<thead>
				<tr>
					<th scope="col">{{ copy.meter }}</th>
					<th scope="col" class="senly-usage-breakdown__numeric">
						{{ copy.included }}
					</th>
					<th scope="col" class="senly-usage-breakdown__numeric">
						{{ copy.used }}
					</th>
					<th scope="col" class="senly-usage-breakdown__numeric">
						{{ copy.overage }}
					</th>
					<th scope="col" class="senly-usage-breakdown__numeric">
						{{ copy.rate }}
					</th>
					<th scope="col" class="senly-usage-breakdown__numeric">
						{{ copy.cost }}
					</th>
				</tr>
			</thead>
			<tbody>
				<tr
					v-for="{ item, tone, overage, per, cost } in rows"
					:key="item.id"
					class="senly-usage-breakdown__row"
					:data-tone="tone"
					:data-overage="overage > 0 ? '' : undefined"
				>
					<th scope="row" class="senly-usage-breakdown__meter">
						<span class="senly-usage-breakdown__name">{{ item.name }}</span>
						<span class="senly-usage-breakdown__unit">{{ item.unit }}</span>
					</th>
					<td
						class="senly-usage-breakdown__numeric senly-usage-breakdown__included"
					>
						<span class="senly-usage-breakdown__label" aria-hidden="true">{{
							copy.included
						}}</span
						>{{
							item.included === undefined
								? copy.noneIncluded
								: formats.numbers.format(item.included)
						}}
					</td>
					<td
						class="senly-usage-breakdown__numeric senly-usage-breakdown__used"
					>
						<span class="senly-usage-breakdown__label" aria-hidden="true">{{
							copy.used
						}}</span>
						<span class="senly-usage-breakdown__value">
							<AnimatedNumber :value="item.used" :locales="locales" />
						</span>
						<span
							v-if="item.included !== undefined"
							class="senly-usage-breakdown__percent"
							>{{
								fill(copy.usedPercent, {
									percent: formats.numbers.format(
										usagePercent(item.used, item.included),
									),
								})
							}}</span
						>
					</td>
					<td
						class="senly-usage-breakdown__numeric senly-usage-breakdown__overage"
					>
						<span class="senly-usage-breakdown__label" aria-hidden="true">{{
							copy.overage
						}}</span>
						<span class="senly-usage-breakdown__value">
							<AnimatedNumber :value="overage" :locales="locales" />
						</span>
					</td>
					<td
						class="senly-usage-breakdown__numeric senly-usage-breakdown__rate"
					>
						<span class="senly-usage-breakdown__label" aria-hidden="true">{{
							copy.rate
						}}</span>
						<span class="senly-usage-breakdown__value"
							>{{ formats.rates.format(item.unitPrice)
							}}<span v-if="per !== 1" class="senly-usage-breakdown__per">{{
								` / ${formats.numbers.format(per)}`
							}}</span></span
						>
					</td>
					<td
						class="senly-usage-breakdown__numeric senly-usage-breakdown__cost"
					>
						<span class="senly-usage-breakdown__label" aria-hidden="true">{{
							copy.cost
						}}</span>
						<span class="senly-usage-breakdown__value">
							<AnimatedNumber
								:value="cost"
								:format="format"
								:locales="locales"
							/>
						</span>
					</td>
				</tr>
			</tbody>
			<tfoot>
				<template v-if="plan">
					<tr class="senly-usage-breakdown__sum">
						<th scope="row" :colspan="USAGE_BREAKDOWN_LABEL_COLUMNS">
							{{ copy.usageCharges }}
						</th>
						<td class="senly-usage-breakdown__numeric">
							<AnimatedNumber
								:value="totals.usageCharges"
								:format="format"
								:locales="locales"
							/>
						</td>
					</tr>
					<tr class="senly-usage-breakdown__sum">
						<th scope="row" :colspan="USAGE_BREAKDOWN_LABEL_COLUMNS">
							{{ copy.basePrice
							}}<span class="senly-usage-breakdown__plan">{{
								` · ${plan.name}`
							}}</span>
						</th>
						<td class="senly-usage-breakdown__numeric">
							<AnimatedNumber
								:value="plan.price"
								:format="format"
								:locales="locales"
							/>
						</td>
					</tr>
				</template>
				<tr class="senly-usage-breakdown__sum senly-usage-breakdown__total">
					<th scope="row" :colspan="USAGE_BREAKDOWN_LABEL_COLUMNS">
						{{ plan ? copy.total : copy.usageCharges }}
					</th>
					<td class="senly-usage-breakdown__numeric">
						<AnimatedNumber
							:value="totals.total"
							:format="format"
							:locales="locales"
						/>
					</td>
				</tr>
			</tfoot>
		</table>
	</section>
</template>
