<script setup lang="ts">
import {
	computed,
	getCurrentInstance,
	nextTick,
	shallowRef,
	useTemplateRef,
} from "vue";

import type {
	CalendarMode,
	CalendarSelected,
	DateRange,
	Matcher,
	MoveBy,
} from "./calendar";
import {
	addMonths,
	addToRange,
	dayLabel,
	isoDate,
	isSameDay,
	isSameMonth,
	matches,
	monthDiff,
	monthId,
	monthWeeks,
	moveDate,
	startOfDay,
	startOfMonth,
} from "./calendar";

export interface CalendarProps {
	mode?: CalendarMode;
	selected?: CalendarSelected;
	month?: Date;
	defaultMonth?: Date;
	startMonth?: Date;
	endMonth?: Date;
	disabled?: Matcher | Matcher[];
	showOutsideDays?: boolean;
	weekStartsOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
	numberOfMonths?: number;
	today?: Date;
	required?: boolean;
}

const props = withDefaults(defineProps<CalendarProps>(), {
	mode: undefined,
	selected: undefined,
	month: undefined,
	defaultMonth: undefined,
	startMonth: undefined,
	endMonth: undefined,
	disabled: undefined,
	showOutsideDays: true,
	weekStartsOn: 0,
	numberOfMonths: 1,
	today: undefined,
	required: false,
});

const emit = defineEmits<{
	"update:selected": [value: CalendarSelected];
	select: [value: CalendarSelected, day: Date];
	"update:month": [month: Date];
}>();

const root = useTemplateRef<HTMLDivElement>("root");
const today = computed(() => startOfDay(props.today ?? new Date()));

function firstSelected(): Date | undefined {
	const value = props.selected;
	if (value instanceof Date) return value;
	if (Array.isArray(value)) return value[0];
	return value?.from;
}

const internalSelected = shallowRef<CalendarSelected>(props.selected);
const listeners = getCurrentInstance()?.vnode.props ?? {};
const controlled = "onSelect" in listeners || "onUpdate:selected" in listeners;
const selected = computed(() =>
	controlled ? props.selected : internalSelected.value,
);

const internalMonth = shallowRef(
	startOfMonth(props.defaultMonth ?? firstSelected() ?? today.value),
);
const navStart = computed(() =>
	props.startMonth ? startOfMonth(props.startMonth) : undefined,
);
const navEnd = computed(() =>
	props.endMonth
		? new Date(props.endMonth.getFullYear(), props.endMonth.getMonth() + 1, 0)
		: undefined,
);

function clampMonth(month: Date): Date {
	const first = startOfMonth(month);
	if (navStart.value && first < navStart.value) return navStart.value;
	if (navEnd.value) {
		const latest = addMonths(
			startOfMonth(navEnd.value),
			1 - props.numberOfMonths,
		);
		if (first > latest) return latest;
	}
	return first;
}

const shownMonth = computed(() =>
	clampMonth(props.month ?? internalMonth.value),
);
const months = computed(() =>
	Array.from({ length: props.numberOfMonths }, (_, index) => {
		const date = addMonths(shownMonth.value, index);
		return { date, weeks: monthWeeks(date, props.weekStartsOn) };
	}),
);
const previousMonth = computed(() => {
	const target = addMonths(shownMonth.value, -1);
	return navStart.value && target < navStart.value ? undefined : target;
});
const nextMonth = computed(() => {
	const target = addMonths(shownMonth.value, 1);
	if (!navEnd.value) return target;
	return monthDiff(target, navEnd.value) < props.numberOfMonths - 1
		? undefined
		: target;
});

function goToMonth(month: Date) {
	const target = clampMonth(month);
	internalMonth.value = target;
	emit("update:month", target);
}

const weekdays = computed(() => {
	const week = monthWeeks(shownMonth.value, props.weekStartsOn)[0] ?? [];
	return week.map((date) => ({
		label: date.toLocaleDateString("en-US", { weekday: "long" }),
		text: date.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2),
	}));
});

function asRange(value: CalendarSelected): DateRange | undefined {
	if (value === undefined || value instanceof Date || Array.isArray(value))
		return undefined;
	return value;
}

function isSelected(date: Date): boolean {
	const value = selected.value;
	if (props.mode === undefined || value === undefined) return false;
	if (value instanceof Date) return isSameDay(value, date);
	if (Array.isArray(value)) return value.some((day) => isSameDay(day, date));
	return matches(date, value);
}

const focused = shallowRef<Date>();
const lastFocused = shallowRef<Date>();

function isOutOfNav(date: Date): boolean {
	return Boolean(
		(navStart.value && date < navStart.value) ||
		(navEnd.value && date > navEnd.value),
	);
}

function modifiersOf(date: Date, displayMonth: Date) {
	const outside = !isSameMonth(date, displayMonth);
	const value = asRange(selected.value);
	const complete = Boolean(props.mode === "range" && value?.from && value.to);
	const selectedDay = isSelected(date);
	const start = complete && isSameDay(date, value?.from);
	const end = complete && isSameDay(date, value?.to);
	return {
		focused: Boolean(
			focused.value && isSameDay(date, focused.value) && !outside,
		),
		disabled: matches(date, props.disabled),
		hidden: isOutOfNav(date) || (!props.showOutsideDays && outside),
		outside,
		today: isSameDay(date, today.value),
		selected: selectedDay,
		range_start: start,
		range_middle: complete && selectedDay && !start && !end,
		range_end: end,
	};
}

type Modifiers = ReturnType<typeof modifiersOf>;
const MODIFIER_ORDER = [
	"focused",
	"disabled",
	"hidden",
	"outside",
	"today",
	"selected",
	"range_start",
	"range_middle",
	"range_end",
] as const;

function dayClass(modifiers: Modifiers): string {
	return [
		"rdp-day",
		...MODIFIER_ORDER.flatMap((name) =>
			modifiers[name] ? [`rdp-${name}`] : [],
		),
	].join(" ");
}

const focusTarget = computed(() => {
	let target: Date | undefined;
	let rank = -1;
	let first: Date | undefined;
	for (const { date: month, weeks } of months.value) {
		for (const date of weeks.flat()) {
			const modifiers = modifiersOf(date, month);
			if (modifiers.disabled || modifiers.hidden || modifiers.outside) continue;
			first ??= date;
			const score = modifiers.focused
				? 3
				: lastFocused.value && isSameDay(date, lastFocused.value)
					? 2
					: modifiers.selected
						? 1
						: modifiers.today
							? 0
							: -1;
			if (score > rank) {
				rank = score;
				target = date;
			}
		}
	}
	return target ?? first;
});

function select(date: Date, modifiers: Modifiers) {
	if (modifiers.disabled || props.mode === undefined) return;
	const value = selected.value;
	let next: CalendarSelected;
	if (props.mode === "single") {
		next = modifiers.selected && !props.required ? undefined : date;
	} else if (props.mode === "multiple") {
		const days = Array.isArray(value) ? value : [];
		next = modifiers.selected
			? days.filter((day) => !isSameDay(day, date))
			: [...days, date];
		if (props.required && Array.isArray(next) && next.length === 0) next = days;
	} else {
		next = addToRange(date, asRange(value));
		if (next === undefined && props.required) next = asRange(value);
	}
	internalSelected.value = next;
	emit("update:selected", next);
	emit("select", next, date);
}

const KEYS = new Map<string, [MoveBy, MoveBy, boolean]>([
	["ArrowLeft", ["day", "month", false]],
	["ArrowRight", ["day", "month", true]],
	["ArrowDown", ["week", "year", true]],
	["ArrowUp", ["week", "year", false]],
	["PageUp", ["month", "year", false]],
	["PageDown", ["month", "year", true]],
	["Home", ["startOfWeek", "startOfWeek", false]],
	["End", ["endOfWeek", "endOfWeek", true]],
]);

function onKeydown(event: KeyboardEvent, date: Date) {
	const move = KEYS.get(event.key);
	if (!move) return;
	event.preventDefault();
	event.stopPropagation();
	const [by, shiftBy, after] = move;
	let next = date;
	for (let attempt = 0; attempt <= 365; attempt++) {
		next = moveDate(
			next,
			event.shiftKey ? shiftBy : by,
			after,
			props.weekStartsOn,
		);
		if (!after && navStart.value && next < navStart.value)
			next = navStart.value;
		if (after && navEnd.value && next > navEnd.value)
			next = startOfDay(navEnd.value);
		if (!matches(next, props.disabled)) break;
	}
	const last = addMonths(shownMonth.value, props.numberOfMonths - 1);
	if (next < shownMonth.value || startOfMonth(next) > last) {
		goToMonth(
			next < shownMonth.value
				? next
				: addMonths(next, 1 - props.numberOfMonths),
		);
	}
	focused.value = next;
	void nextTick(() =>
		root.value
			?.querySelector<HTMLButtonElement>(
				`td[data-day="${isoDate(next)}"]:not([data-outside]) .rdp-day_button`,
			)
			?.focus(),
	);
}

function onFocus(date: Date) {
	focused.value = date;
	lastFocused.value = date;
}

function onBlur() {
	focused.value = undefined;
}

function monthLabel(date: Date): string {
	return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

defineExpose({ goToMonth });
</script>

<template>
	<div
		ref="root"
		class="rdp-root senly-calendar"
		lang="en-US"
		:data-mode="mode"
		data-slot="calendar"
	>
		<div class="rdp-months">
			<nav class="rdp-nav" aria-label="Navigation bar">
				<button
					type="button"
					class="rdp-button_previous"
					:tabindex="previousMonth ? undefined : -1"
					:aria-disabled="previousMonth ? undefined : 'true'"
					aria-label="Go to the Previous Month"
					@click="previousMonth && goToMonth(previousMonth)"
				>
					<svg
						viewBox="0 0 16 16"
						fill="none"
						aria-hidden="true"
						class="senly-calendar__chevron rdp-chevron"
					>
						<path
							d="m10 4-4 4 4 4"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						/>
					</svg>
				</button>
				<button
					type="button"
					class="rdp-button_next"
					:tabindex="nextMonth ? undefined : -1"
					:aria-disabled="nextMonth ? undefined : 'true'"
					aria-label="Go to the Next Month"
					@click="nextMonth && goToMonth(nextMonth)"
				>
					<svg
						viewBox="0 0 16 16"
						fill="none"
						aria-hidden="true"
						class="senly-calendar__chevron rdp-chevron"
					>
						<path
							d="m6 4 4 4-4 4"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						/>
					</svg>
				</button>
			</nav>
			<div
				v-for="(calendarMonth, displayIndex) in months"
				:key="monthId(calendarMonth.date)"
				class="rdp-month"
			>
				<slot
					name="caption"
					:month="calendarMonth.date"
					:displayIndex="displayIndex"
					:goToMonth="goToMonth"
					:startMonth="startMonth"
					:endMonth="endMonth"
					className="rdp-month_caption"
				>
					<div class="rdp-month_caption">
						<span
							><span class="senly-calendar__caption-month">{{
								calendarMonth.date.toLocaleDateString(undefined, {
									month: "long",
								})
							}}</span
							>{{ " "
							}}<span class="senly-calendar__caption-year">{{
								calendarMonth.date.getFullYear()
							}}</span></span
						>
					</div>
				</slot>
				<table
					role="grid"
					:aria-multiselectable="
						mode === 'multiple' || mode === 'range' ? 'true' : 'false'
					"
					:aria-label="monthLabel(calendarMonth.date)"
					class="rdp-month_grid"
				>
					<thead aria-hidden="true">
						<tr class="rdp-weekdays">
							<th
								v-for="weekday in weekdays"
								:key="weekday.label"
								:aria-label="weekday.label"
								class="rdp-weekday"
								scope="col"
							>
								{{ weekday.text }}
							</th>
						</tr>
					</thead>
					<tbody class="rdp-weeks">
						<tr
							v-for="week in calendarMonth.weeks"
							:key="isoDate(week[0] ?? calendarMonth.date)"
							class="rdp-week"
						>
							<template v-for="date in week" :key="isoDate(date)">
								<td
									v-for="modifiers in [modifiersOf(date, calendarMonth.date)]"
									:key="isoDate(date)"
									:class="dayClass(modifiers)"
									role="gridcell"
									:aria-selected="modifiers.selected || undefined"
									:data-day="isoDate(date)"
									:data-month="modifiers.outside ? monthId(date) : undefined"
									:data-selected="modifiers.selected || undefined"
									:data-disabled="modifiers.disabled || undefined"
									:data-hidden="modifiers.hidden || undefined"
									:data-outside="modifiers.outside || undefined"
									:data-focused="modifiers.focused || undefined"
									:data-today="modifiers.today || undefined"
								>
									<button
										v-if="!modifiers.hidden"
										class="rdp-day_button"
										type="button"
										:disabled="
											(modifiers.disabled && !modifiers.focused) || undefined
										"
										:aria-disabled="
											(modifiers.disabled && modifiers.focused) || undefined
										"
										:tabindex="
											focusTarget &&
											isSameDay(focusTarget, date) &&
											!modifiers.outside
												? 0
												: -1
										"
										:aria-label="`${modifiers.today ? 'Today, ' : ''}${dayLabel(date)}${modifiers.selected ? ', selected' : ''}`"
										@click="select(date, modifiers)"
										@focus="onFocus(date)"
										@blur="onBlur"
										@keydown="onKeydown($event, date)"
									>
										{{ date.getDate() }}
									</button>
								</td>
							</template>
						</tr>
					</tbody>
				</table>
			</div>
		</div>
	</div>
</template>
