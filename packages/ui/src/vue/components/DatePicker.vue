<script setup lang="ts">
import { computed, shallowRef } from "vue";

import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import type { CalendarSelected } from "./calendar";
import { startOfDay } from "./calendar";
import Calendar from "./Calendar.vue";

export interface DatePickerProps {
	modelValue?: Date;
	defaultValue?: Date;
	minDate?: Date;
	placeholder?: string;
	locale?: string;
	disabled?: boolean;
}

defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<DatePickerProps>(), {
	modelValue: undefined,
	defaultValue: undefined,
	minDate: undefined,
	placeholder: "Pick a date",
	locale: undefined,
});
const emit = defineEmits<{ "update:modelValue": [date: Date | undefined] }>();

const internal = shallowRef(props.defaultValue);
const date = computed(() =>
	props.modelValue === undefined ? internal.value : props.modelValue,
);
const open = shallowRef(false);
const min = computed(() =>
	props.minDate ? startOfDay(props.minDate) : undefined,
);

function select(next: CalendarSelected) {
	const day = next instanceof Date ? next : undefined;
	internal.value = day;
	emit("update:modelValue", day);
	open.value = false;
}
</script>

<template>
	<Popover v-model:open="open">
		<PopoverTrigger
			data-slot="date-picker"
			class="senly-date-picker"
			:data-placeholder="date ? undefined : ''"
			:disabled="disabled"
			v-bind="$attrs"
		>
			<svg
				viewBox="0 0 16 16"
				fill="none"
				aria-hidden="true"
				class="senly-date-picker__glyph"
			>
				<rect
					x="2.5"
					y="3.5"
					width="11"
					height="10"
					rx="1.5"
					stroke="currentColor"
					stroke-width="1.5"
				/>
				<path
					d="M2.5 6.5h11M5.5 2v3M10.5 2v3"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
				/>
			</svg>
			<span class="senly-date-picker__value">{{
				date
					? date.toLocaleDateString(locale, {
							month: "short",
							day: "numeric",
							year: "numeric",
						})
					: placeholder
			}}</span>
		</PopoverTrigger>
		<PopoverContent align="start" class="senly-date-picker__popover">
			<Calendar
				mode="single"
				:selected="date"
				:default-month="date ?? min"
				:start-month="min"
				:disabled="min ? { before: min } : undefined"
				:show-outside-days="false"
				@select="select"
			/>
		</PopoverContent>
	</Popover>
</template>
