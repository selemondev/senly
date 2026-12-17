<script setup lang="ts">
import { computed, shallowRef } from "vue";

import Button from "./Button.vue";
import type { DateRange } from "./calendar";
import { isSameDay, startOfDay } from "./calendar";
import Calendar from "./Calendar.vue";
import type { DateRangeField, DateRangePreset } from "./date-range-picker";
import { DEFAULT_PRESETS, daysBetween } from "./date-range-picker";

export interface DateRangePickerProps {
	title?: string;
	startLabel?: string;
	endLabel?: string;
	modelValue?: DateRange;
	defaultValue?: DateRange;
	minDate?: Date;
	presets?: DateRangePreset[];
	locale?: string;
}

const props = withDefaults(defineProps<DateRangePickerProps>(), {
	title: "Dates",
	startLabel: "Start",
	endLabel: "End",
	modelValue: undefined,
	defaultValue: undefined,
	minDate: undefined,
	presets: () => DEFAULT_PRESETS,
	locale: undefined,
});
const emit = defineEmits<{ "update:modelValue": [range: DateRange] }>();

const today = startOfDay(new Date());
const min = computed(() => (props.minDate ? startOfDay(props.minDate) : today));
const internal = shallowRef<DateRange>(
	props.defaultValue ?? { from: undefined, to: undefined },
);
const range = computed(() => props.modelValue ?? internal.value);
const from = computed(() => range.value.from);
const to = computed(() => range.value.to);
const active = shallowRef<DateRangeField>(
	from.value && !to.value ? "end" : "start",
);
const month = shallowRef<Date>(from.value ?? min.value);

function commit(next: DateRange) {
	internal.value = next;
	emit("update:modelValue", next);
}

function pickDay(day: Date) {
	const start = from.value;
	if (
		(start && to.value) ||
		active.value === "start" ||
		!start ||
		day <= start
	) {
		commit({ from: day, to: undefined });
		active.value = "end";
		return;
	}
	commit({ from: start, to: day });
	active.value = "start";
}

function clear() {
	commit({ from: undefined, to: undefined });
	active.value = "start";
}

function applyPreset(preset: DateRangePreset) {
	const next = preset.range(from.value ?? min.value);
	commit(next);
	active.value = "start";
	if (next.from) month.value = next.from;
}

const status = computed(() => {
	if (from.value && to.value) {
		const days = daysBetween(from.value, to.value);
		return `${days} day${days === 1 ? "" : "s"}`;
	}
	return from.value
		? `Pick ${props.endLabel.toLocaleLowerCase(props.locale)} date`
		: "Add dates";
});

const fields = computed(() => [
	{ field: "start" as const, label: props.startLabel, date: from.value },
	{ field: "end" as const, label: props.endLabel, date: to.value },
]);

const presetStates = computed(() =>
	props.presets.map((preset) => {
		const preview = preset.range(from.value ?? min.value);
		return {
			preset,
			selected:
				isSameDay(preview.from, from.value) && isSameDay(preview.to, to.value),
		};
	}),
);
</script>

<template>
	<div data-slot="date-range-picker" class="senly-date-range-picker">
		<div class="senly-date-range-picker__header">
			<span class="senly-date-range-picker__title">{{ title }}</span>
			<span
				class="senly-date-range-picker__status"
				:data-complete="from && to ? '' : undefined"
				aria-live="polite"
				>{{ status }}</span
			>
		</div>

		<div class="senly-date-range-picker__surface">
			<div class="senly-date-range-picker__fields">
				<button
					v-for="item in fields"
					:key="item.field"
					type="button"
					class="senly-date-range-picker__field"
					:data-active="active === item.field ? '' : undefined"
					:aria-pressed="active === item.field"
					@click="active = item.field"
				>
					<span class="senly-date-range-picker__field-label">{{
						item.label
					}}</span>
					<span
						class="senly-date-range-picker__field-value"
						:data-placeholder="item.date ? undefined : ''"
						>{{
							item.date
								? item.date.toLocaleDateString(locale, {
										month: "short",
										day: "numeric",
									})
								: "Add date"
						}}</span
					>
				</button>
			</div>

			<Calendar
				v-model:month="month"
				mode="range"
				class="senly-date-range-picker__calendar"
				:selected="from ? range : undefined"
				:start-month="min"
				:disabled="{ before: min }"
				:show-outside-days="false"
				:week-starts-on="1"
				@select="(_next, day) => pickDay(day)"
			/>
		</div>

		<div class="senly-date-range-picker__footer">
			<div class="senly-date-range-picker__presets">
				<Button
					v-for="state in presetStates"
					:key="state.preset.label"
					variant="outline"
					size="sm"
					class="senly-date-range-picker__preset"
					:data-selected="state.selected ? '' : undefined"
					:aria-pressed="state.selected"
					@click="applyPreset(state.preset)"
				>
					{{ state.preset.label }}
				</Button>
			</div>
			<Button
				variant="ghost"
				size="sm"
				class="senly-date-range-picker__clear"
				:disabled="!from"
				@click="clear"
			>
				Clear
			</Button>
		</div>
	</div>
</template>
