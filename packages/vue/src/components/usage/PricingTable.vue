<script setup lang="ts">
import {
	type AnimatedNumberFormat,
	hasYearlyPricing,
	planPrice,
	PRICING_TABLE_DEFAULTS,
	type PricingInterval,
	type PricingPlan as CorePricingPlan,
	pricingColumns,
	showsPricePeriod,
} from "@senly/billing-core";
import { computed, ref, type VNodeChild } from "vue";

import RenderNode from "../../internal/RenderNode";
import Badge from "../../ui/Badge.vue";
import Button from "../../ui/Button.vue";
import AnimatedNumber from "../portal/AnimatedNumber.vue";

export type PricingPlan = CorePricingPlan<VNodeChild>;

export type PricingTableProps = {
	plans: PricingPlan[];
	/** Controlled interval (`v-model:interval`); when set, clicks only emit and never switch locally. */
	interval?: PricingInterval;
	defaultInterval?: PricingInterval;
	currentPlanId?: string;
	monthlyLabel?: VNodeChild;
	yearlyLabel?: VNodeChild;
	yearlyBadge?: VNodeChild;
	intervalLabel?: string;
	ctaLabel?: string;
	currentPlanLabel?: string;
	perMonthLabel?: string;
	perYearLabel?: string;
	format?: AnimatedNumberFormat;
	locales?: string;
};

const props = withDefaults(defineProps<PricingTableProps>(), {
	defaultInterval: "monthly",
	monthlyLabel: PRICING_TABLE_DEFAULTS.monthlyLabel,
	yearlyLabel: PRICING_TABLE_DEFAULTS.yearlyLabel,
	yearlyBadge: undefined,
	intervalLabel: PRICING_TABLE_DEFAULTS.intervalLabel,
	ctaLabel: PRICING_TABLE_DEFAULTS.ctaLabel,
	currentPlanLabel: PRICING_TABLE_DEFAULTS.currentPlanLabel,
	perMonthLabel: PRICING_TABLE_DEFAULTS.perMonthLabel,
	perYearLabel: PRICING_TABLE_DEFAULTS.perYearLabel,
});

const emit = defineEmits<{
	select: [planId: string, interval: PricingInterval];
	"update:interval": [interval: PricingInterval];
	"interval-change": [interval: PricingInterval];
}>();

const uncontrolled = ref(props.defaultInterval);
const interval = computed(() => props.interval ?? uncontrolled.value);
const hasYearly = computed(() => hasYearlyPricing(props.plans));
const rows = computed(() =>
	props.plans.map((plan) => ({
		plan,
		price: planPrice(plan, interval.value),
		isCurrent: plan.id === props.currentPlanId,
	})),
);

function setInterval(next: PricingInterval) {
	if (next === interval.value) return;
	if (props.interval === undefined) uncontrolled.value = next;
	emit("update:interval", next);
	emit("interval-change", next);
}
</script>

<template>
	<div class="senly-pricing-table" :data-columns="pricingColumns(plans.length)">
		<div v-if="hasYearly" class="senly-pricing-table__toolbar">
			<div
				role="group"
				:aria-label="intervalLabel"
				class="senly-pricing-table__intervals"
				:data-interval="interval"
			>
				<span class="senly-pricing-table__thumb" aria-hidden="true" />
				<button
					type="button"
					class="senly-pricing-table__interval"
					:aria-pressed="interval === 'monthly'"
					@click="setInterval('monthly')"
				>
					<RenderNode :node="monthlyLabel" />
				</button>
				<button
					type="button"
					class="senly-pricing-table__interval"
					:aria-pressed="interval === 'yearly'"
					@click="setInterval('yearly')"
				>
					<RenderNode :node="yearlyLabel" /><span
						v-if="yearlyBadge"
						class="senly-pricing-table__saving"
						><RenderNode :node="yearlyBadge"
					/></span>
				</button>
			</div>
		</div>
		<ul class="senly-pricing-table__grid">
			<li
				v-for="{ plan, price, isCurrent } in rows"
				:key="plan.id"
				class="senly-pricing-table__plan"
				:data-highlighted="plan.highlighted ? '' : undefined"
				:data-current="isCurrent ? '' : undefined"
			>
				<div class="senly-pricing-table__header">
					<div class="senly-pricing-table__title-row">
						<h3 class="senly-pricing-table__name">{{ plan.name }}</h3>
						<Badge
							v-if="plan.badge"
							:variant="plan.highlighted ? 'default' : 'secondary'"
							class="senly-pricing-table__badge"
						>
							{{ plan.badge }}
						</Badge>
					</div>
					<p v-if="plan.description" class="senly-pricing-table__description">
						{{ plan.description }}
					</p>
				</div>
				<div class="senly-pricing-table__price">
					<p
						v-if="price.kind === 'number'"
						class="senly-pricing-table__price-line"
						data-active=""
					>
						<AnimatedNumber
							class="senly-pricing-table__amount"
							:value="price.value"
							:format="format"
							:locales="locales"
						/>
						<span class="senly-pricing-table__periods">
							<span
								class="senly-pricing-table__period"
								:data-active="price.yearly ? undefined : ''"
								:aria-hidden="price.yearly ? true : undefined"
								>{{ perMonthLabel }}</span
							>
							<span
								v-if="price.hasYearly"
								class="senly-pricing-table__period"
								:data-active="price.yearly ? '' : undefined"
								:aria-hidden="price.yearly ? undefined : true"
								>{{ perYearLabel }}</span
							>
						</span>
					</p>
					<template v-else>
						<p
							class="senly-pricing-table__price-line"
							:data-active="price.yearly ? undefined : ''"
							:aria-hidden="price.yearly ? true : undefined"
						>
							<span class="senly-pricing-table__amount"
								><RenderNode :node="price.monthly"
							/></span>
							<span
								v-if="showsPricePeriod(price.monthly)"
								class="senly-pricing-table__period"
								>{{ perMonthLabel }}</span
							>
						</p>
						<p
							v-if="price.yearlyAmount != null"
							class="senly-pricing-table__price-line"
							:data-active="price.yearly ? '' : undefined"
							:aria-hidden="price.yearly ? undefined : true"
						>
							<span class="senly-pricing-table__amount"
								><RenderNode :node="price.yearlyAmount"
							/></span>
							<span
								v-if="showsPricePeriod(price.yearlyAmount)"
								class="senly-pricing-table__period"
								>{{ perYearLabel }}</span
							>
						</p>
					</template>
				</div>
				<ul
					v-if="plan.features.length > 0"
					class="senly-pricing-table__features"
				>
					<li
						v-for="feature in plan.features"
						:key="feature"
						class="senly-pricing-table__feature"
					>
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
						<span>{{ feature }}</span>
					</li>
				</ul>
				<span v-if="isCurrent" class="senly-pricing-table__current">{{
					currentPlanLabel
				}}</span>
				<Button
					v-else
					class="senly-pricing-table__cta"
					:variant="plan.highlighted ? 'default' : 'outline'"
					@click="emit('select', plan.id, price.yearly ? 'yearly' : 'monthly')"
				>
					{{ plan.ctaLabel ?? ctaLabel }}
				</Button>
			</li>
		</ul>
	</div>
</template>
