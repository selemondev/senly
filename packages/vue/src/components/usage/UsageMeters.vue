<script setup lang="ts">
import {
	formatNumber as defaultFormatNumber,
	meterView,
	metersNearLimit,
	sharedResetDate,
	type UsageMeter,
	USAGE_METERS_DEFAULTS,
} from "@senly/billing-core";
import { computed, useId, type VNodeChild } from "vue";

import RenderNode from "../../internal/RenderNode";
import Button from "../../ui/Button.vue";
import AnimatedNumber from "../portal/AnimatedNumber.vue";

export type UsageMetersProps = {
	meters: UsageMeter[];
	title?: VNodeChild;
	period?: string;
	/** Bound by `@upgrade`; the upgrade button only shows when a listener exists, as in React. */
	onUpgrade?: () => void;
	formatNumber?: (n: number) => string;
	upgradeLabel?: VNodeChild;
	upgradeHint?: VNodeChild;
	emptyLabel?: VNodeChild;
};

const props = withDefaults(defineProps<UsageMetersProps>(), {
	title: USAGE_METERS_DEFAULTS.title,
	formatNumber: defaultFormatNumber,
	upgradeLabel: USAGE_METERS_DEFAULTS.upgradeLabel,
	upgradeHint: USAGE_METERS_DEFAULTS.upgradeHint,
	emptyLabel: USAGE_METERS_DEFAULTS.emptyLabel,
});

const headingId = useId();
const rowId = useId();
const sharedReset = computed(() => sharedResetDate(props.meters));
const showUpgrade = computed(
	() => metersNearLimit(props.meters) && props.onUpgrade !== undefined,
);
const showFooter = computed(
	() => showUpgrade.value || sharedReset.value !== undefined,
);
// A custom formatter can return any string, so only the default format rolls.
const rolls = computed(() => props.formatNumber === defaultFormatNumber);
const rows = computed(() =>
	props.meters.map((meter) => ({
		meter,
		view: meterView(meter, props.formatNumber),
	})),
);
</script>

<template>
	<section :aria-labelledby="headingId" class="senly-usage-meters">
		<header class="senly-usage-meters__header">
			<h2 :id="headingId" class="senly-usage-meters__title">
				<RenderNode :node="title" />
			</h2>
			<p v-if="period" class="senly-usage-meters__period">{{ period }}</p>
		</header>

		<p v-if="meters.length === 0" class="senly-usage-meters__empty">
			<RenderNode :node="emptyLabel" />
		</p>
		<ul v-else class="senly-usage-meters__list">
			<li
				v-for="({ meter, view }, index) in rows"
				:key="meter.id"
				class="senly-usage-meters__item"
				:data-tone="view.tone"
			>
				<div class="senly-usage-meters__row">
					<span :id="`${rowId}-${index}`" class="senly-usage-meters__name">{{
						meter.name
					}}</span>
					<span class="senly-usage-meters__value">
						<template v-if="view.limit === undefined">
							<span class="senly-usage-meters__used"
								><AnimatedNumber v-if="rolls" :value="meter.used" /><template
									v-else
									>{{ view.used }}</template
								></span
							>{{ " " }}{{ meter.unit }}
						</template>
						<template v-else>
							<span class="senly-usage-meters__used"
								><AnimatedNumber v-if="rolls" :value="meter.used" /><template
									v-else
									>{{ view.used }}</template
								></span
							><span class="senly-usage-meters__limit"
								>{{ " / " }}{{ view.limit }}{{ " " }}{{ meter.unit }}</span
							>
						</template>
					</span>
				</div>
				<div
					v-if="view.ratio !== null && meter.limit !== undefined"
					role="progressbar"
					:aria-labelledby="`${rowId}-${index}`"
					aria-valuemin="0"
					:aria-valuemax="meter.limit"
					:aria-valuenow="Math.min(meter.used, meter.limit)"
					:aria-valuetext="view.valueText"
					class="senly-usage-meters__track"
				>
					<div
						class="senly-usage-meters__indicator"
						:style="{ width: view.width }"
					/>
				</div>
				<div class="senly-usage-meters__meta">
					<span v-if="view.status" class="senly-usage-meters__status">{{
						view.status
					}}</span>
					<span
						v-if="sharedReset === undefined && meter.resetsOn"
						class="senly-usage-meters__reset"
						>{{ `Resets ${meter.resetsOn}` }}</span
					>
				</div>
			</li>
		</ul>

		<footer v-if="showFooter" class="senly-usage-meters__footer">
			<div class="senly-usage-meters__footer-text">
				<p v-if="showUpgrade" class="senly-usage-meters__hint">
					<RenderNode :node="upgradeHint" />
				</p>
				<p v-if="sharedReset" class="senly-usage-meters__resets">
					{{ `Usage resets on ${sharedReset}` }}
				</p>
			</div>
			<Button v-if="showUpgrade" size="sm" @click="onUpgrade?.()">
				<RenderNode :node="upgradeLabel" />
			</Button>
		</footer>
	</section>
</template>
