<script setup lang="ts">
import {
	DEFAULT_USAGE_ALERT_CHANNELS,
	DEFAULT_USAGE_ALERT_PRESETS,
	defaultUsageAlertsLabels,
	EMPTY_USAGE_ALERT_RULE,
	EMPTY_USAGE_ALERTS_VALUE,
	formatNumber as defaultFormatNumber,
	limitedUsageMeters,
	serializeUsageAlerts,
	toggleUsageAlertChannel,
	type UsageAlertChannel,
	type UsageAlertRule,
	type UsageAlertsLabels,
	type UsageAlertsSaveStatus,
	usageAlertsStatusText,
	type UsageAlertsValue,
	type UsageMeter,
	withoutEmptyUsageAlertRules,
} from "@senly/billing-core";
import { computed, ref, shallowRef, useId, watch } from "vue";

import Button from "../../ui/Button.vue";
import UsageAlertChip from "./UsageAlertChip.vue";
import UsageAlertRow from "./UsageAlertRow.vue";

export type UsageAlertsProps = {
	/** Meters without a positive limit are left out: thresholds need a limit to measure against. */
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
	channels?: UsageAlertChannel[];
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
const status = ref<UsageAlertsSaveStatus>("idle");
const invalid = shallowRef<ReadonlySet<string>>(new Set());
// Cancel remounts the rows so a half-typed custom value is dropped too.
const resetKey = ref(0);
let saveRun = 0;
let emittedKey: string | undefined;

// A value the host loads or replaces becomes the clean state; the echo of a change made here does not.
watch(
	() => props.modelValue && serializeUsageAlerts(props.modelValue),
	(valueKey) => {
		if (props.modelValue === undefined || valueKey === emittedKey) return;
		baseline.value = props.modelValue;
		invalid.value = new Set();
		resetKey.value++;
	},
);

const limited = computed(() => limitedUsageMeters(props.meters));
const dirty = computed(
	() =>
		serializeUsageAlerts(current.value) !==
		serializeUsageAlerts(baseline.value),
);
// With no meter to alert on, the channel choice and its warning are noise.
const showChannels = computed(
	() => props.channels.length > 0 && limited.value.length > 0,
);
const missingChannel = computed(
	() => showChannels.value && current.value.channels.length === 0,
);
const canSave = computed(
	() =>
		dirty.value &&
		status.value !== "saving" &&
		!missingChannel.value &&
		invalid.value.size === 0,
);
const statusText = computed(() =>
	usageAlertsStatusText(status.value, dirty.value, copy.value),
);

function commit(change: UsageAlertsValue) {
	const next = withoutEmptyUsageAlertRules(change);
	if (props.modelValue === undefined) uncontrolled.value = next;
	else emittedKey = serializeUsageAlerts(next);
	emit("update:modelValue", next);
	emit("change", next);
	if (status.value === "saved" || status.value === "error") {
		status.value = "idle";
	}
}

function updateRule(id: string, patch: Partial<UsageAlertRule>) {
	const rule = current.value.rules[id] ?? EMPTY_USAGE_ALERT_RULE;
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

async function save() {
	if (!props.onSave || !canSave.value) return;
	const run = ++saveRun;
	const snapshot = withoutEmptyUsageAlertRules(current.value);
	const savedFrom = baseline.value;
	status.value = "saving";
	try {
		await props.onSave(snapshot);
		if (run !== saveRun) return;
		// A value the host replaced while saving is already the clean state.
		if (baseline.value === savedFrom) baseline.value = snapshot;
		status.value = "saved";
	} catch {
		if (run !== saveRun) return;
		status.value = "error";
	}
}

function cancel() {
	saveRun++;
	invalid.value = new Set();
	resetKey.value++;
	commit(baseline.value);
	status.value = "idle";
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
			<div v-if="showChannels" class="senly-usage-alerts__channels">
				<span :id="channelsId" class="senly-usage-alerts__channels-label">{{
					copy.channels
				}}</span>
				<div
					role="group"
					:aria-labelledby="channelsId"
					class="senly-usage-alerts__chips"
				>
					<UsageAlertChip
						v-for="channel in channels"
						:key="channel"
						:pressed="current.channels.includes(channel)"
						@toggle="
							commit({
								...current,
								channels: toggleUsageAlertChannel(current.channels, channel),
							})
						"
						>{{ copy[channel] }}</UsageAlertChip
					>
				</div>
				<p
					v-if="missingChannel"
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
				:key="`${meter.id}:${resetKey}`"
				:meter="meter"
				:rule="current.rules[meter.id] ?? EMPTY_USAGE_ALERT_RULE"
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
			:data-status="status"
		>
			<p
				role="status"
				aria-live="polite"
				class="senly-usage-alerts__status"
				:data-dirty="dirty ? '' : undefined"
			>
				{{ statusText }}
			</p>
			<div class="senly-usage-alerts__actions">
				<Button
					size="sm"
					variant="ghost"
					:disabled="!dirty || status === 'saving'"
					focusable-when-disabled
					@click="cancel"
				>
					{{ copy.cancel }}
				</Button>
				<!-- Save stays focusable through saving and saved, so focus is not dropped to the page. -->
				<Button
					size="sm"
					:disabled="!canSave"
					:aria-describedby="missingChannel ? noChannelId : undefined"
					focusable-when-disabled
					:aria-busy="status === 'saving' || undefined"
					@click="save"
				>
					{{ copy.save }}
				</Button>
			</div>
		</footer>
	</section>
</template>
