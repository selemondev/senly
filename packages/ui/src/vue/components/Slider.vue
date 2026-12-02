<script setup lang="ts">
import { SliderRange, SliderRoot, SliderThumb, SliderTrack } from "reka-ui";
import type { CSSProperties, StyleValue } from "vue";
import { computed } from "vue";

export interface SliderProps {
	defaultValue?: number | number[];
	min?: number;
	max?: number;
	step?: number;
	disabled?: boolean;
	orientation?: "horizontal" | "vertical";
	name?: string;
	minStepsBetweenThumbs?: number;
}

const props = withDefaults(defineProps<SliderProps>(), {
	defaultValue: undefined,
	min: 0,
	max: 100,
	step: 1,
	orientation: "horizontal",
	name: undefined,
	minStepsBetweenThumbs: 0,
});
const model = defineModel<number | number[]>();
const emit = defineEmits<{ valueCommit: [value: number | number[]] }>();

const current = computed(() => model.value ?? props.defaultValue ?? props.min);
const values = computed(() =>
	Array.isArray(current.value) ? current.value : [current.value],
);
const vertical = computed(() => props.orientation === "vertical");

const REKA_EDGES = ["left", "right", "top", "bottom", "transform"] as const;

function withoutRekaEdges(
	style: Record<string, string | number>,
): CSSProperties {
	const cleared: CSSProperties = { ...style };
	for (const edge of REKA_EDGES)
		if (!(edge in style)) cleared[edge] = undefined;
	return cleared;
}

function percent(value: number): number {
	return ((value - props.min) * 100) / (props.max - props.min);
}

function thumbStyle(value: number): StyleValue {
	const position = `${percent(value)}%`;
	return withoutRekaEdges(
		vertical.value
			? {
					position: "absolute",
					bottom: position,
					left: "50%",
					translate: "-50% 50%",
				}
			: {
					position: "absolute",
					insetInlineStart: position,
					top: "50%",
					translate: "-50% -50%",
				},
	);
}

const indicatorStyle = computed<StyleValue>(() => {
	const first = percent(values.value[0] ?? props.min);
	const last = percent(values.value.at(-1) ?? props.min);
	const range = values.value.length > 1;
	const start = range ? `${first}%` : 0;
	const size = `${range ? last - first : first}%`;
	return withoutRekaEdges(
		vertical.value
			? { position: "relative", width: "inherit", bottom: start, height: size }
			: {
					position: "relative",
					height: "inherit",
					insetInlineStart: start,
					width: size,
				},
	);
});

function toModel(next: number[]): number | number[] {
	return Array.isArray(current.value) ? next : (next[0] ?? props.min);
}

function onUpdate(next: number[] | undefined) {
	if (next) model.value = toModel(next);
}
</script>

<template>
	<SliderRoot
		:model-value="values"
		:min="min"
		:max="max"
		:step="step"
		:disabled="disabled"
		:orientation="orientation"
		:name="name"
		:min-steps-between-thumbs="minStepsBetweenThumbs"
		as="div"
		role="group"
		data-slot="slider"
		:data-orientation="orientation"
		class="senly-slider"
		@update:model-value="onUpdate"
		@value-commit="emit('valueCommit', toModel($event))"
	>
		<div
			class="senly-slider__control"
			:data-orientation="orientation"
			:data-disabled="disabled ? '' : undefined"
		>
			<SliderTrack as="div" class="senly-slider__track">
				<SliderRange as-child>
					<div class="senly-slider__indicator" :style="indicatorStyle" />
				</SliderRange>
				<SliderThumb v-for="(value, index) in values" :key="index" as-child>
					<div
						:data-index="index"
						class="senly-slider__thumb"
						:style="thumbStyle(value)"
					/>
				</SliderThumb>
			</SliderTrack>
		</div>
	</SliderRoot>
</template>
