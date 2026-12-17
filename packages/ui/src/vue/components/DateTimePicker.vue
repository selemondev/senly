<script setup lang="ts">
import { computed, shallowRef, useId, useTemplateRef } from "vue";

import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../select";
import Button from "./Button.vue";
import type { CalendarSelected, Matcher } from "./calendar";
import Calendar from "./Calendar.vue";
import type { DateTimePickerMode, Parts } from "./date-time-picker";
import {
	bound,
	dayOf,
	format,
	parse,
	partsOf,
	typedDay,
} from "./date-time-picker";
import DateTimePickerSegment from "./DateTimePickerSegment.vue";
import { XIcon } from "./icons";
import Input from "./Input.vue";

export interface DateTimePickerProps {
	mode?: DateTimePickerMode;
	modelValue: string;
	id?: string;
	name?: string;
	disabled?: boolean;
	invalid?: boolean;
	placeholder?: string;
	clearable?: boolean;
	min?: string;
	max?: string;
	locale?: string;
	ariaLabel?: string;
	ariaDescribedby?: string;
}

const props = withDefaults(defineProps<DateTimePickerProps>(), {
	mode: "datetime",
	id: undefined,
	name: undefined,
	placeholder: undefined,
	min: undefined,
	max: undefined,
	locale: undefined,
	ariaLabel: undefined,
	ariaDescribedby: undefined,
});
const emit = defineEmits<{ "update:modelValue": [value: string] }>();

const YEAR_SPAN = 50;
const MONTHS = Array.from({ length: 12 }, (_, index) => ({
	value: String(index),
	label: new Date(2000, index, 1).toLocaleDateString(undefined, {
		month: "long",
	}),
}));

const parts = computed(() => parse(props.modelValue));
const minParts = computed(() => parse(props.min));
const maxParts = computed(() => parse(props.max));
const open = shallowRef(false);
const month = shallowRef(
	dayOf(parts.value ?? minParts.value ?? partsOf(new Date())),
);
const typed = shallowRef<string | null>(null);
const timeLabelId = useId();
const valueId = useId();
const typedId = useId();
const root = useTemplateRef<HTMLDivElement>("root");

function commit(next: Parts) {
	let result = format(next, props.mode);
	const lowest = bound(props.min, props.mode, "min");
	const highest = bound(props.max, props.mode, "max");
	if (lowest && result < lowest) result = lowest;
	if (highest && result > highest) result = highest;
	emit("update:modelValue", result);
}

function onOpenChange(next: boolean) {
	if (next)
		month.value = dayOf(parts.value ?? minParts.value ?? partsOf(new Date()));
	typed.value = null;
	open.value = next;
}

const thisYear = new Date().getFullYear();
const startMonth = computed(() =>
	minParts.value
		? dayOf(minParts.value)
		: new Date(
				Math.min(thisYear - YEAR_SPAN, parts.value?.year ?? thisYear),
				0,
				1,
			),
);
const endMonth = computed(() =>
	maxParts.value
		? dayOf(maxParts.value)
		: new Date(
				Math.max(thisYear + YEAR_SPAN, parts.value?.year ?? thisYear),
				11,
				1,
			),
);
const years = computed(() => {
	const list: string[] = [];
	for (
		let year = startMonth.value.getFullYear();
		year <= endMonth.value.getFullYear();
		year++
	) {
		list.push(String(year));
	}
	return list;
});

function jump(
	goToMonth: (month: Date) => void,
	year: number,
	monthIndex: number,
) {
	const target = new Date(year, monthIndex, 1);
	const lowest = new Date(
		startMonth.value.getFullYear(),
		startMonth.value.getMonth(),
		1,
	);
	const highest = new Date(
		endMonth.value.getFullYear(),
		endMonth.value.getMonth(),
		1,
	);
	goToMonth(target < lowest ? lowest : target > highest ? highest : target);
}

function typeDay(text: string) {
	typed.value = text;
	const day = typedDay(text);
	if (!day) return;
	const next = {
		...day,
		hour: parts.value?.hour ?? 0,
		minute: parts.value?.minute ?? 0,
	};
	month.value = dayOf(next);
	commit(next);
}

function selectDay(day: CalendarSelected) {
	typed.value = null;
	if (!(day instanceof Date)) return;
	commit({
		...partsOf(day),
		hour: parts.value?.hour ?? 0,
		minute: parts.value?.minute ?? 0,
	});
	if (props.mode === "date") open.value = false;
}

function setTime(field: "hour" | "minute", next: number) {
	const base = parts.value ?? { ...partsOf(new Date()), hour: 0, minute: 0 };
	commit({ ...base, [field]: next });
}

function now() {
	const current = partsOf(new Date());
	month.value = dayOf(current);
	commit(current);
	if (props.mode === "date") open.value = false;
}

const display = computed(() => {
	const value = parts.value;
	if (!value) return undefined;
	const date =
		props.mode === "date"
			? dayOf(value)
			: new Date(
					value.year,
					value.month - 1,
					value.day,
					value.hour,
					value.minute,
				);
	const options: Intl.DateTimeFormatOptions = {
		month: "short",
		day: "numeric",
		year: "numeric",
	};
	if (props.mode === "datetime") {
		options.hour = "2-digit";
		options.minute = "2-digit";
		options.hourCycle = "h23";
	}
	return date.toLocaleString(props.locale, options);
});

const disabledDays = computed(() => {
	const matchers: Matcher[] = [];
	if (minParts.value) matchers.push({ before: dayOf(minParts.value) });
	if (maxParts.value) matchers.push({ after: dayOf(maxParts.value) });
	return matchers.length ? matchers : undefined;
});

const showClear = computed(
	() => props.clearable && Boolean(props.modelValue) && !props.disabled,
);
const typedInvalid = computed(
	() => typed.value !== null && typed.value !== "" && !typedDay(typed.value),
);

function focusDay(event: Event) {
	if (!(event.currentTarget instanceof HTMLElement)) return;
	const day = event.currentTarget.querySelector<HTMLElement>(
		'.rdp-day_button[tabindex="0"]',
	);
	if (!day) return;
	event.preventDefault();
	day.focus();
}

function clearFromTrigger() {
	emit("update:modelValue", "");
	root.value
		?.querySelector<HTMLElement>(".senly-date-time-picker__trigger")
		?.focus();
}
</script>

<template>
	<div
		ref="root"
		data-slot="date-time-picker"
		class="senly-date-time-picker"
		:data-clearable="showClear ? '' : undefined"
	>
		<Popover :open="open" @update:open="onOpenChange">
			<PopoverTrigger
				:id="id"
				type="button"
				:name="name"
				class="senly-date-picker senly-date-time-picker__trigger"
				:data-placeholder="display ? undefined : ''"
				:disabled="disabled"
				:aria-invalid="invalid || undefined"
				:aria-label="ariaLabel"
				:aria-describedby="
					ariaDescribedby ? `${valueId} ${ariaDescribedby}` : valueId
				"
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
				<span :id="valueId" class="senly-date-picker__value">{{
					display ??
					placeholder ??
					(mode === "date" ? "Pick a date" : "Pick a date and time")
				}}</span>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				class="senly-date-picker__popover senly-date-time-picker__popover"
				@open-auto-focus="focusDay"
			>
				<div class="senly-date-time-picker__typed">
					<label :for="typedId" class="senly-date-time-picker__time-label"
						>Date</label
					>
					<Input
						:id="typedId"
						class="senly-date-time-picker__typed-input"
						inputmode="numeric"
						autocomplete="off"
						spellcheck="false"
						placeholder="YYYY-MM-DD"
						:model-value="typed ?? (parts ? format(parts, 'date') : '')"
						:aria-invalid="typedInvalid ? 'true' : undefined"
						@update:model-value="typeDay(String($event ?? ''))"
						@blur="typed = null"
					/>
				</div>
				<Calendar
					v-model:month="month"
					mode="single"
					:selected="parts ? dayOf(parts) : undefined"
					:start-month="startMonth"
					:end-month="endMonth"
					:disabled="disabledDays"
					:show-outside-days="false"
					@select="selectDay"
				>
					<template #caption="caption">
						<div :class="[caption.className, 'senly-date-time-picker__jump']">
							<Select
								:model-value="String(caption.month.getMonth())"
								@update:model-value="
									jump(
										caption.goToMonth,
										caption.month.getFullYear(),
										Number($event),
									)
								"
							>
								<SelectTrigger size="sm" aria-label="Month">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem
										v-for="item in MONTHS"
										:key="item.value"
										:value="item.value"
									>
										{{ item.label }}
									</SelectItem>
								</SelectContent>
							</Select>
							<Select
								:model-value="String(caption.month.getFullYear())"
								@update:model-value="
									jump(
										caption.goToMonth,
										Number($event),
										caption.month.getMonth(),
									)
								"
							>
								<SelectTrigger size="sm" aria-label="Year">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem v-for="year in years" :key="year" :value="year">
										{{ year }}
									</SelectItem>
								</SelectContent>
							</Select>
						</div>
					</template>
				</Calendar>
				<div v-if="mode === 'datetime'" class="senly-date-time-picker__time">
					<span :id="timeLabelId" class="senly-date-time-picker__time-label"
						>Time</span
					>
					<div
						role="group"
						:aria-labelledby="timeLabelId"
						class="senly-date-time-picker__segments"
					>
						<DateTimePickerSegment
							label="Hours"
							:value="parts?.hour"
							:limit="23"
							@commit="setTime('hour', $event)"
						/>
						<span aria-hidden="true" class="senly-date-time-picker__colon"
							>:</span
						>
						<DateTimePickerSegment
							label="Minutes"
							:value="parts?.minute"
							:limit="59"
							@commit="setTime('minute', $event)"
						/>
					</div>
				</div>
				<div class="senly-date-time-picker__footer">
					<Button type="button" variant="ghost" size="sm" @click="now">
						{{ mode === "date" ? "Today" : "Now" }}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						@click="emit('update:modelValue', '')"
					>
						Clear
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						class="senly-date-time-picker__done"
						@click="open = false"
					>
						Done
					</Button>
				</div>
			</PopoverContent>
		</Popover>
		<Button
			v-if="showClear"
			type="button"
			variant="ghost"
			size="icon-xs"
			class="senly-date-time-picker__clear"
			:aria-label="mode === 'date' ? 'Clear date' : 'Clear date and time'"
			@click="clearFromTrigger"
		>
			<component :is="XIcon" />
		</Button>
	</div>
</template>
