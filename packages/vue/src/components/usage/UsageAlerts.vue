<script setup lang="ts">
import {
	activeUsageAlertErrors,
	DEFAULT_USAGE_ALERT_CHANNELS,
	DEFAULT_USAGE_ALERT_PRESETS,
	defaultUsageAlertsLabels,
	emitUsageAlertsValue,
	EMPTY_USAGE_ALERTS_VALUE,
	formatNumber as defaultFormatNumber,
	limitedUsageMeters,
	receiveUsageAlertsValue,
	startUsageAlertsValueSync,
	toggleUsageAlertChannel,
	type UsageAlertChannel,
	type UsageAlertRule,
	type UsageAlertsLabels,
	usageAlertRuleFor,
	usageAlertsFormState,
	usageAlertsSaveMachine,
	usageAlertsStatusText,
	type UsageAlertsValue,
	type UsageMeter,
	withoutEmptyUsageAlertRules,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import { computed, ref, shallowRef, useId, watch, watchEffect } from "vue";

import { useMachineActor } from "../../internal/machine-actor";
import UsageAlertChip from "./UsageAlertChip.vue";
import UsageAlertRow from "./UsageAlertRow.vue";

export type UsageAlertsProps = {
	/** Meters to alert on; meters without a positive limit are left out. */
	meters: UsageMeter[];
	/** Bound by `v-model`; uncontrolled from `defaultValue` when absent. */
	modelValue?: UsageAlertsValue;
	defaultValue?: UsageAlertsValue;
	/** Bound by `@save`; adds a Save and Cancel footer, and changes count as unsaved until it resolves. */
	onSave?: (value: UsageAlertsValue) => void | Promise<void>;
	presets?: number[];
	allowCustom?: boolean;
	allowStopAtLimit?: boolean;
	/** Channels offered; pass an empty array to hide the choice. */
	channels?: readonly UsageAlertChannel[];
	formatNumber?: (n: number) => string;
	labels?: Partial<UsageAlertsLabels>;
};

const props = withDefaults(defineProps<UsageAlertsProps>(), {
	presets: () => DEFAULT_USAGE_ALERT_PRESETS,
	allowCustom: true,
	allowStopAtLimit: true,
	channels: () => DEFAULT_USAGE_ALERT_CHANNELS,
	formatNumber: defaultFormatNumber,
});

const emit = defineEmits<{
	"update:modelValue": [value: UsageAlertsValue];
	change: [value: UsageAlertsValue];
}>();

const copy = computed(() => ({ ...defaultUsageAlertsLabels, ...props.labels }));
const headingId = useId();
const descriptionId = useId();
const channelsId = useId();
const noChannelId = useId();
const uncontrolled = shallowRef(
	props.defaultValue ?? props.modelValue ?? EMPTY_USAGE_ALERTS_VALUE,
);
const current = computed(() => props.modelValue ?? uncontrolled.value);
const baseline = shallowRef(current.value);
const saveActor = useMachineActor(
	usageAlertsSaveMachine,
	undefined,
	({ value: saved, savedFrom }) => {
		if (baseline.value === savedFrom) baseline.value = saved;
	},
);
const invalid = shallowRef<ReadonlySet<string>>(new Set());
const resetKey = ref(0);
let valueSync = startUsageAlertsValueSync(props.modelValue);

watch(
	() => receiveUsageAlertsValue(valueSync, props.modelValue),
	(change) => {
		if (!change) return;
		valueSync = change.sync;
		if (!change.resetTo) return;
		saveActor.send({ type: "CANCEL" });
		baseline.value = change.resetTo;
		invalid.value = new Set();
		resetKey.value++;
	},
);

const limited = computed(() => limitedUsageMeters(props.meters));
watchEffect(() => {
	const active = activeUsageAlertErrors(
		invalid.value,
		limited.value,
		props.allowCustom,
	);
	if (active !== invalid.value) invalid.value = active;
});
const form = computed(() =>
	usageAlertsFormState({
		current: current.value,
		baseline: baseline.value,
		channels: props.channels,
		labels: copy.value,
		hasMeters: limited.value.length > 0,
		hasSave: !!props.onSave,
		invalid: invalid.value.size > 0,
		status: saveActor.snapshot.value.value,
	}),
);
const statusText = computed(() =>
	usageAlertsStatusText(form.value.status, form.value.dirty, copy.value),
);

function commit(change: UsageAlertsValue) {
	const next = withoutEmptyUsageAlertRules(change);
	if (props.modelValue === undefined) uncontrolled.value = next;
	valueSync = emitUsageAlertsValue(valueSync, next);
	emit("update:modelValue", next);
	emit("change", next);
	saveActor.send({ type: "EDIT" });
}

function updateRule(id: string, patch: Partial<UsageAlertRule>) {
	const rule = usageAlertRuleFor(current.value, id);
	commit({
		...current.value,
		rules: { ...current.value.rules, [id]: { ...rule, ...patch } },
	});
}

function setMeterInvalid(id: string, isInvalid: boolean) {
	if (invalid.value.has(id) === isInvalid) return;
	const next = new Set(invalid.value);
	if (isInvalid) next.add(id);
	else next.delete(id);
	invalid.value = next;
}

function save() {
	if (!props.onSave || !form.value.canSave) return;
	saveActor.send({
		type: "SAVE",
		value: withoutEmptyUsageAlertRules(current.value),
		savedFrom: baseline.value,
		save: props.onSave,
	});
}

function cancel() {
	saveActor.send({ type: "CANCEL" });
	invalid.value = new Set();
	resetKey.value++;
	commit(baseline.value);
}
</script>

<template>
	<section
		:aria-labelledby="headingId"
		:aria-describedby="descriptionId"
		class="senly-usage-alerts"
	>
		<header class="senly-usage-alerts__header">
			<div class="senly-usage-alerts__heading">
				<h2 :id="headingId" class="senly-usage-alerts__title">
					{{ copy.title }}
				</h2>
				<p :id="descriptionId" class="senly-usage-alerts__description">
					{{ copy.description }}
				</p>
			</div>
			<div
				v-if="form.visibleChannels.length"
				class="senly-usage-alerts__channels"
			>
				<span :id="channelsId" class="senly-usage-alerts__channels-label">{{
					copy.channels
				}}</span>
				<div
					role="group"
					:aria-labelledby="channelsId"
					:aria-describedby="form.missingChannel ? noChannelId : undefined"
					class="senly-usage-alerts__chips"
				>
					<UsageAlertChip
						v-for="{ channel, label, pressed } in form.visibleChannels"
						:key="channel"
						:pressed="pressed"
						:title="label"
						@toggle="
							commit({
								...current,
								channels: toggleUsageAlertChannel(current.channels, channel),
							})
						"
						>{{ label }}</UsageAlertChip
					>
				</div>
				<p
					v-if="form.missingChannel"
					:id="noChannelId"
					role="status"
					class="senly-usage-alerts__warning"
				>
					{{ copy.noChannel }}
				</p>
			</div>
		</header>

		<p v-if="limited.length === 0" class="senly-usage-alerts__empty">
			{{ copy.empty }}
		</p>
		<ul v-else class="senly-usage-alerts__list">
			<UsageAlertRow
				v-for="meter in limited"
				:key="`${meter.id}:${resetKey}:${allowCustom}`"
				:meter="meter"
				:rule="usageAlertRuleFor(current, meter.id)"
				:presets="presets"
				:allow-custom="allowCustom"
				:allow-stop-at-limit="allowStopAtLimit"
				:format-number="formatNumber"
				:copy="copy"
				@change="updateRule(meter.id, $event)"
				@invalid-change="setMeterInvalid(meter.id, $event)"
			/>
		</ul>

		<footer
			v-if="onSave"
			class="senly-usage-alerts__footer"
			:data-status="form.status"
		>
			<p
				role="status"
				aria-live="polite"
				class="senly-usage-alerts__status"
				:data-dirty="form.dirty ? '' : undefined"
			>
				{{ statusText }}
			</p>
			<div class="senly-usage-alerts__actions">
				<Button
					size="sm"
					variant="ghost"
					:disabled="!form.dirty || form.status === 'saving'"
					focusable-when-disabled
					@click="cancel"
				>
					{{ copy.cancel }}
				</Button>
				<Button
					size="sm"
					:disabled="!form.canSave"
					:aria-describedby="form.missingChannel ? noChannelId : undefined"
					focusable-when-disabled
					:pending="form.status === 'saving'"
					@click="save"
				>
					{{ copy.save }}
				</Button>
			</div>
		</footer>
	</section>
</template>
