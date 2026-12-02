<script setup lang="ts">
import {
	fill,
	parseUsageAlertCustom,
	toggleUsageAlertThreshold,
	type UsageAlertMeter,
	usageAlertMeterView,
	type UsageAlertRule,
	type UsageAlertsLabels,
	usageAlertStopNote,
	usageAlertThresholdReached,
	usageAlertThresholdTone,
} from "@senly/billing-core";
import { Switch } from "@senly/ui/vue/switch";
import { computed, ref, useId } from "vue";

import UsageAlertChip from "./UsageAlertChip.vue";

const props = defineProps<{
	meter: UsageAlertMeter;
	rule: UsageAlertRule;
	presets: number[];
	allowCustom: boolean;
	allowStopAtLimit: boolean;
	formatNumber: (n: number) => string;
	copy: UsageAlertsLabels;
}>();

const emit = defineEmits<{
	change: [patch: Partial<UsageAlertRule>];
	"invalid-change": [invalid: boolean];
}>();

const nameId = useId();
const customId = useId();
const customErrorId = useId();
const noteId = useId();
const draft = ref<string | null>(null);
const view = computed(() =>
	usageAlertMeterView(props.meter, props.formatNumber, props.copy),
);
const customText = computed(
	() =>
		draft.value ??
		(props.rule.custom === null ? "" : String(props.rule.custom)),
);
const draftInvalid = computed(
	() =>
		draft.value !== null && parseUsageAlertCustom(draft.value) === undefined,
);
const customReached = computed(() =>
	usageAlertThresholdReached(view.value.percent, props.rule.custom),
);

function editCustom(event: Event) {
	if (!(event.target instanceof HTMLInputElement)) return;
	const next = event.target.value;
	const parsed = parseUsageAlertCustom(next);
	draft.value = next;
	emit("invalid-change", parsed === undefined);
	if (parsed !== undefined && parsed !== props.rule.custom) {
		emit("change", { custom: parsed });
	}
}
</script>

<template>
	<li class="senly-usage-alerts__item" :data-tone="view.tone">
		<div class="senly-usage-alerts__meter">
			<div class="senly-usage-alerts__row">
				<span :id="nameId" class="senly-usage-alerts__name">{{
					meter.name
				}}</span>
				<span class="senly-usage-alerts__value"
					><span class="senly-usage-alerts__used">{{ view.used }}</span
					>{{ ` / ${view.limit} ${meter.unit}` }}</span
				>
			</div>
			<div
				role="progressbar"
				:aria-labelledby="nameId"
				aria-valuemin="0"
				:aria-valuemax="meter.limit"
				:aria-valuenow="view.valueNow"
				:aria-valuetext="view.valueText"
				class="senly-usage-alerts__track"
			>
				<div
					class="senly-usage-alerts__indicator"
					:style="{ width: view.width }"
				/>
			</div>
			<span class="senly-usage-alerts__percent">{{ view.usedLabel }}</span>
		</div>

		<div class="senly-usage-alerts__controls">
			<div
				role="group"
				:aria-label="fill(copy.thresholds, { meter: meter.name })"
				class="senly-usage-alerts__chips"
			>
				<span aria-hidden="true" class="senly-usage-alerts__lead">{{
					copy.alertAt
				}}</span>
				<UsageAlertChip
					v-for="preset in presets"
					:key="preset"
					:pressed="rule.thresholds.includes(preset)"
					:tone="usageAlertThresholdTone(preset)"
					:reached="usageAlertThresholdReached(view.percent, preset)"
					:reached-label="copy.reached"
					@toggle="
						emit('change', {
							thresholds: toggleUsageAlertThreshold(rule.thresholds, preset),
						})
					"
					>{{ `${preset}%` }}</UsageAlertChip
				>
				<span
					v-if="allowCustom"
					class="senly-usage-alerts__custom"
					:data-filled="rule.custom !== null ? '' : undefined"
					:data-tone="
						customReached
							? usageAlertThresholdTone(rule.custom ?? 0)
							: undefined
					"
				>
					<label
						:for="customId"
						aria-hidden="true"
						class="senly-usage-alerts__custom-label"
						>{{ copy.custom }}</label
					>
					<input
						:id="customId"
						type="text"
						inputmode="numeric"
						autocomplete="off"
						maxlength="3"
						placeholder="–"
						:aria-label="fill(copy.customName, { meter: meter.name })"
						:aria-invalid="draftInvalid || undefined"
						:aria-describedby="draftInvalid ? customErrorId : undefined"
						class="senly-usage-alerts__custom-input"
						:value="customText"
						@input="editCustom"
						@blur="draftInvalid ? undefined : (draft = null)"
					/>
					<span aria-hidden="true" class="senly-usage-alerts__suffix">%</span>
					<template v-if="customReached">
						<span aria-hidden="true" class="senly-usage-alerts__dot" />
						<span class="senly-usage-alerts__sr-only">{{
							`${rule.custom}% ${copy.reached}`
						}}</span>
					</template>
				</span>
			</div>
			<p
				v-if="draftInvalid"
				:id="customErrorId"
				class="senly-usage-alerts__error"
			>
				{{ copy.customInvalid }}
			</p>

			<div v-if="allowStopAtLimit" class="senly-usage-alerts__cap">
				<label class="senly-usage-alerts__cap-label">
					<Switch
						:model-value="rule.stopAtLimit"
						:aria-describedby="noteId"
						@update:model-value="emit('change', { stopAtLimit: $event })"
					/>{{ copy.stopAtLimit }}
				</label>
				<p :id="noteId" class="senly-usage-alerts__note">
					{{
						usageAlertStopNote(copy, rule.stopAtLimit, view.limit, meter.unit)
					}}
				</p>
			</div>
		</div>
	</li>
</template>
