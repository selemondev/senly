<script setup lang="ts">
import { computed } from "vue";

export interface ProgressProps {
	value?: number | null;
	min?: number;
	max?: number;
	/** Formats the value for `aria-valuetext`; percent of the range when omitted. */
	format?: Intl.NumberFormatOptions;
	locale?: Intl.LocalesArgument;
	getAriaValueText?: (formattedValue: string, value: number | null) => string;
}

const props = withDefaults(defineProps<ProgressProps>(), {
	value: null,
	min: 0,
	max: 100,
});

const hidden = {
	clipPath: "inset(50%)",
	overflow: "hidden",
	whiteSpace: "nowrap",
	border: "0",
	padding: "0",
	width: "1px",
	height: "1px",
	margin: "-1px",
	position: "fixed",
	top: "0",
	left: "0",
} as const;

const state = computed(() => {
	const { value, min, max, format, locale } = props;
	if (value === null || !Number.isFinite(value)) {
		return {
			status: "indeterminate" as const,
			now: undefined,
			percent: null,
			formatted: "",
			text: "indeterminate progress",
		};
	}
	const raw = ((value - min) * 100) / (max - min);
	const percent = Math.min(Math.max(Number.isNaN(raw) ? 0 : raw, 0), 100);
	const now = Math.min(Math.max(value, min), max);
	const formatted = format
		? new Intl.NumberFormat(locale, format).format(now)
		: new Intl.NumberFormat(locale, { style: "percent" }).format(percent / 100);
	return {
		status: now === max ? ("complete" as const) : ("progressing" as const),
		now,
		percent,
		formatted,
		text: formatted,
	};
});

const attrs = computed(() => ({
	"data-indeterminate": state.value.status === "indeterminate" ? "" : undefined,
	"data-progressing": state.value.status === "progressing" ? "" : undefined,
	"data-complete": state.value.status === "complete" ? "" : undefined,
}));

const indicatorStyle = computed(() =>
	state.value.percent === null
		? undefined
		: {
				insetInlineStart: "0",
				height: "inherit",
				width: `${state.value.percent}%`,
			},
);
</script>

<template>
	<div
		v-bind="attrs"
		:aria-valuemax="max"
		:aria-valuemin="min"
		:aria-valuenow="state.now"
		:aria-valuetext="
			getAriaValueText ? getAriaValueText(state.formatted, value) : state.text
		"
		role="progressbar"
		data-slot="progress"
		class="senly-progress"
	>
		<div v-bind="attrs" class="senly-progress__track">
			<div
				v-bind="attrs"
				:style="indicatorStyle"
				class="senly-progress__indicator"
			/>
		</div>
		<span role="presentation" :style="hidden">x</span>
	</div>
</template>
