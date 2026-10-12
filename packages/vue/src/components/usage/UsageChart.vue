<script setup lang="ts">
import {
	type ChartPoint,
	computeUsageChartGeometry,
	createCanvasTextMeasurer,
	easeUsageChart,
	isReducedMotion,
	roundedRectPath,
	safeKey,
	tooltipPosition,
	USAGE_CHART_ANIMATION,
	USAGE_CHART_DEFAULTS,
	USAGE_CHART_LAYOUT,
	type UsageChartDatum,
	type UsageChartFrame,
	type UsageChartRange,
	type UsageChartSeries,
	resolveSeries,
	usageChartFrame,
	usageChartFrameOf,
	usageChartGradientId,
	watchReducedMotion,
} from "@senly/billing-core/chart";
import {
	computed,
	nextTick,
	onBeforeUnmount,
	ref,
	shallowRef,
	useId,
	type VNodeChild,
	watch,
} from "vue";

import RenderNode from "../../internal/RenderNode";
import type { ChartConfig } from "../../ui/chart";
import ChartContainer from "../../ui/ChartContainer.vue";
import ChartTooltipContent from "../../ui/ChartTooltipContent.vue";
import ToggleGroup from "../../ui/ToggleGroup.vue";
import ToggleGroupItem from "../../ui/ToggleGroupItem.vue";
import AnimatedNumber from "../portal/AnimatedNumber.vue";

export type UsageChartProps = {
	title: string;
	description?: string;
	data: UsageChartDatum[];
	series: UsageChartSeries[];
	type?: "area" | "bar";
	total?: VNodeChild | number;
	totalLabel?: string;
	ranges?: UsageChartRange[];
	/** Controlled range (`v-model:range`); when set, picks only emit and never switch locally. */
	range?: string;
	defaultRange?: string;
	rangeLabel?: string;
	formatValue?: (value: number) => string;
	emptyLabel?: string;
};

const props = withDefaults(defineProps<UsageChartProps>(), {
	type: "area",
	total: undefined,
	totalLabel: USAGE_CHART_DEFAULTS.totalLabel,
	rangeLabel: USAGE_CHART_DEFAULTS.rangeLabel,
	formatValue: (value: number) => value.toLocaleString(),
	emptyLabel: USAGE_CHART_DEFAULTS.emptyLabel,
});

const emit = defineEmits<{
	"update:range": [value: string];
	"range-change": [value: string];
}>();
const uncontrolledRange = ref(props.defaultRange ?? props.ranges?.[0]?.value);

const headingId = useId();
const resolved = computed(() => resolveSeries(props.series));
const config = computed<ChartConfig>(() =>
	Object.fromEntries(
		resolved.value.map((item) => [
			item.safeKey,
			{ label: item.label, color: item.color },
		]),
	),
);
const activeRange = computed(() => props.range ?? uncontrolledRange.value);

function handleRange(next: string[] | undefined) {
	const value = next?.[0];
	// Single-select toggle groups emit [] when the pressed item is clicked again.
	if (value === undefined || value === activeRange.value) return;
	if (props.range === undefined) uncontrolledRange.value = value;
	emit("update:range", value);
	emit("range-change", value);
}

const reducedMotion = ref(isReducedMotion());
const stopWatchingMotion = watchReducedMotion((reduced) => {
	reducedMotion.value = reduced;
});

const container = ref<HTMLDivElement>();
const size = shallowRef<{ width: number; height: number }>();
const measureText = shallowRef<(text: string) => number>();
let observer: ResizeObserver | undefined;

function measure(element: HTMLElement) {
	const rect = element.getBoundingClientRect();
	const width = Math.round(rect.width);
	const height = Math.round(rect.height);
	if (size.value?.width !== width || size.value?.height !== height) {
		size.value = width > 0 && height > 0 ? { width, height } : undefined;
	}
}

watch(
	container,
	(element, _, onCleanup) => {
		if (!element) {
			size.value = undefined;
			return;
		}
		const style = getComputedStyle(element);
		measureText.value = createCanvasTextMeasurer(
			`${style.fontStyle} ${style.fontWeight} ${USAGE_CHART_LAYOUT.fontSize}px ${style.fontFamily}`,
		);
		measure(element);
		if (typeof ResizeObserver === "undefined") return;
		observer = new ResizeObserver(() => measure(element));
		observer.observe(element);
		onCleanup(() => observer?.disconnect());
	},
	{ flush: "post" },
);

const geometry = computed(() =>
	size.value && props.data.length > 0
		? computeUsageChartGeometry({
				data: props.data,
				series: props.series,
				type: props.type,
				width: size.value.width,
				height: size.value.height,
				formatValue: props.formatValue,
				measureText: measureText.value,
			})
		: undefined,
);

const frame = shallowRef<UsageChartFrame | null>(null);
let animation = 0;

watch(
	geometry,
	(next, previous) => {
		cancelAnimationFrame(animation);
		if (!next || next.empty) {
			frame.value = null;
			return;
		}
		if (reducedMotion.value) {
			frame.value = usageChartFrameOf(next);
			return;
		}
		// React mounts a different recharts chart per type, so a type switch replays the entrance.
		const from =
			previous && !previous.empty && previous.type === next.type
				? frame.value
				: null;
		const { duration } = USAGE_CHART_ANIMATION[next.type];
		frame.value = usageChartFrame(from, next, 0);
		let start: number | undefined;
		const step = (now: number) => {
			start ??= now;
			const elapsed = Math.min(1, (now - start) / duration);
			frame.value = usageChartFrame(from, next, easeUsageChart(elapsed));
			if (elapsed < 1) animation = requestAnimationFrame(step);
		};
		animation = requestAnimationFrame(step);
	},
	{ flush: "sync" },
);

watch(reducedMotion, (reduced) => {
	if (!reduced || !geometry.value || geometry.value.empty) return;
	cancelAnimationFrame(animation);
	frame.value = usageChartFrameOf(geometry.value);
});

const hover = shallowRef<{ index: number; anchor: ChartPoint }>();
// Recharts' accessibility layer keeps the keyboard index across blur and Enter; only `active` toggles.
const keyboard = shallowRef<{ index: number | null; active: boolean }>({
	index: null,
	active: false,
});
const active = computed(() => {
	if (hover.value) return hover.value;
	const { index, active: shown } = keyboard.value;
	if (!shown || index === null || index >= props.data.length) return undefined;
	return { index, anchor: keyboardAnchor(index) };
});
const tooltipWrapper = ref<HTMLDivElement>();
const tooltipSize = shallowRef({ width: 0, height: 0 });

const tooltip = computed(() =>
	active.value ? geometry.value?.tooltip(active.value.index) : undefined,
);
const cursor = computed(() =>
	active.value ? geometry.value?.cursor(active.value.index) : undefined,
);
const activeDots = computed(() =>
	active.value ? (geometry.value?.activeDots(active.value.index) ?? []) : [],
);
const placement = computed(() => {
	if (!active.value || !geometry.value || !tooltip.value) return undefined;
	const anchor = { x: tooltip.value.x, y: active.value.anchor.y };
	const position = tooltipPosition({
		anchor,
		size: tooltipSize.value,
		bounds: geometry.value.plot,
	});
	return {
		position,
		horizontal: position.x >= anchor.x ? "right" : "left",
		vertical: position.y >= anchor.y ? "bottom" : "top",
	};
});

watch(tooltip, async (current) => {
	if (!current) return;
	await nextTick();
	const rect = tooltipWrapper.value?.getBoundingClientRect();
	if (
		rect &&
		(rect.width !== tooltipSize.value.width ||
			rect.height !== tooltipSize.value.height)
	) {
		tooltipSize.value = { width: rect.width, height: rect.height };
	}
});

function pointerMove(event: MouseEvent) {
	if (!geometry.value || !(event.currentTarget instanceof SVGSVGElement)) {
		return;
	}
	const rect = event.currentTarget.getBoundingClientRect();
	const x = event.clientX - rect.left;
	const y = event.clientY - rect.top;
	const index = geometry.value.indexAt(x, y);
	hover.value = index === null ? undefined : { index, anchor: { x, y } };
	// Hovering a day hands the tooltip to the mouse, so leaving the chart does not bring the keyboard one back.
	if (index !== null && keyboard.value.active) {
		keyboard.value = { ...keyboard.value, active: false };
	}
}

// Recharts anchors keyboard tooltips at (offset.top + chart height) / 2, not the plot's middle.
function keyboardAnchor(index: number): ChartPoint {
	const plot = geometry.value?.plot ?? { x: 0, y: 0, width: 0, height: 0 };
	return {
		x: geometry.value?.categoryX[index] ?? plot.x,
		y: (plot.y + (size.value?.height ?? 0)) / 2,
	};
}

function keyboardMove(event: KeyboardEvent) {
	const count = props.data.length;
	const { index, active: shown } = keyboard.value;
	if (event.key === "Enter") {
		if (index !== null && index < count)
			keyboard.value = { index, active: !shown };
		return;
	}
	if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
	const step = event.key === "ArrowRight" ? 1 : -1;
	const next =
		index === null || index >= count
			? step > 0
				? 0
				: count - 1
			: index + step;
	if (next < 0 || next >= count) return;
	keyboard.value = { index: next, active: true };
}

// Recharts throttles hover to the next frame, so a click's hover lands after its focus and hides the keyboard tooltip.
let pointerPressed = false;
function focusChart() {
	if (keyboard.value.index === null && props.data.length > 0) {
		keyboard.value = { index: 0, active: !pointerPressed };
	}
	pointerPressed = false;
}

function blurChart() {
	if (keyboard.value.active)
		keyboard.value = { ...keyboard.value, active: false };
}

onBeforeUnmount(() => {
	cancelAnimationFrame(animation);
	stopWatchingMotion();
	observer?.disconnect();
});
</script>

<template>
	<section :aria-labelledby="headingId" class="senly-usage-chart">
		<header class="senly-usage-chart__header">
			<div class="senly-usage-chart__heading">
				<h3 :id="headingId" class="senly-usage-chart__title">{{ title }}</h3>
				<p v-if="description" class="senly-usage-chart__description">
					{{ description }}
				</p>
			</div>
			<ToggleGroup
				v-if="ranges && ranges.length > 0"
				:aria-label="rangeLabel"
				class="senly-usage-chart__ranges"
				:model-value="activeRange === undefined ? [] : [activeRange]"
				@update:model-value="handleRange"
			>
				<ToggleGroupItem
					v-for="item in ranges"
					:key="item.value"
					:value="item.value"
					class="senly-usage-chart__range"
				>
					{{ item.label }}
				</ToggleGroupItem>
			</ToggleGroup>
		</header>
		<div v-if="total !== undefined" class="senly-usage-chart__total">
			<span class="senly-usage-chart__total-label">{{ totalLabel }}</span>
			<span class="senly-usage-chart__total-value">
				<AnimatedNumber v-if="typeof total === 'number'" :value="total" />
				<RenderNode v-else :node="total" />
			</span>
		</div>
		<ul v-if="series.length > 1" class="senly-usage-chart__legend">
			<li
				v-for="item in resolved"
				:key="item.key"
				class="senly-usage-chart__legend-item"
			>
				<!-- The series colour variables live on the chart container, which this legend sits outside of. -->
				<span
					aria-hidden="true"
					class="senly-usage-chart__swatch"
					:style="{ background: item.color }"
				/>{{ item.label }}
			</li>
		</ul>
		<div class="senly-usage-chart__plot">
			<p v-if="data.length === 0" class="senly-usage-chart__empty">
				{{ emptyLabel }}
			</p>
			<ChartContainer v-else :config="config" role="img" :aria-label="title">
				<div
					ref="container"
					class="recharts-responsive-container"
					style="width: 100%; height: 100%; min-width: 0"
				>
					<div style="width: 0px; height: 0px; overflow: visible">
						<div
							v-if="geometry && size"
							class="recharts-wrapper"
							:style="{
								position: 'relative',
								cursor: 'default',
								width: `${size.width}px`,
								height: `${size.height}px`,
							}"
						>
							<div
								ref="tooltipWrapper"
								tabindex="-1"
								:class="[
									'recharts-tooltip-wrapper',
									placement &&
										`recharts-tooltip-wrapper-${placement.horizontal} recharts-tooltip-wrapper-${placement.vertical}`,
								]"
								:style="{
									visibility: tooltip ? 'visible' : 'hidden',
									pointerEvents: 'none',
									position: 'absolute',
									top: '0px',
									left: '0px',
									transform: placement
										? `translate(${placement.position.x}px, ${placement.position.y}px)`
										: undefined,
								}"
							>
								<ChartTooltipContent
									:active="tooltip !== undefined && tooltip !== null"
									:label="tooltip?.label"
									:payload="
										tooltip?.items.map((item) => ({
											name: item.name,
											color: item.color,
											value: item.formattedValue,
										}))
									"
								/>
							</div>
							<svg
								role="application"
								tabindex="0"
								class="recharts-surface"
								:width="size.width"
								:height="size.height"
								:viewBox="`0 0 ${size.width} ${size.height}`"
								style="width: 100%; height: 100%; display: block"
								@mousemove="pointerMove"
								@mouseleave="hover = undefined"
								@pointerdown="pointerPressed = true"
								@pointerup="pointerPressed = false"
								@focus="focusChart"
								@blur="blurChart"
								@keydown="keyboardMove"
							>
								<g class="recharts-cartesian-grid">
									<g class="recharts-cartesian-grid-horizontal">
										<line
											v-for="y in geometry.gridLines"
											:key="y"
											stroke-dasharray="3 3"
											stroke="#ccc"
											fill="none"
											:x1="geometry.plot.x"
											:y1="y"
											:x2="geometry.plot.x + geometry.plot.width"
											:y2="y"
										/>
									</g>
								</g>
								<defs v-if="geometry.type === 'area'">
									<linearGradient
										v-for="item in resolved"
										:id="usageChartGradientId(headingId, item.key)"
										:key="item.key"
										x1="0"
										y1="0"
										x2="0"
										y2="1"
									>
										<stop
											offset="0%"
											:style="{ stopColor: item.colorVar, stopOpacity: 0.24 }"
										/>
										<stop
											offset="100%"
											:style="{ stopColor: item.colorVar, stopOpacity: 0 }"
										/>
									</linearGradient>
									<template
										v-for="area in frame?.areas ?? []"
										:key="area.series.key"
									>
										<clipPath
											v-if="area.reveal"
											:id="`senly-usage-reveal-${safeKey(headingId)}-${area.series.safeKey}`"
										>
											<rect
												:x="area.reveal.x"
												:y="area.reveal.y"
												:width="area.reveal.width"
												:height="area.reveal.height"
											/>
										</clipPath>
									</template>
								</defs>
								<!-- Recharts paints the bar cursor under the bars but the line cursor and active dots over the areas, below the axes. -->
								<path
									v-if="cursor?.type === 'rect'"
									class="recharts-rectangle recharts-tooltip-cursor"
									fill="var(--senly-color-muted, #f0f0f2)"
									stroke="none"
									pointer-events="none"
									:d="
										roundedRectPath(
											cursor.x,
											cursor.y,
											cursor.width,
											cursor.height,
											[0, 0, 0, 0],
										)
									"
								/>
								<g
									v-for="area in data.length > 1 ? (frame?.areas ?? []) : []"
									:key="area.series.key"
									class="recharts-layer recharts-area"
									:clip-path="
										area.reveal
											? `url(#senly-usage-reveal-${safeKey(headingId)}-${area.series.safeKey})`
											: undefined
									"
								>
									<path
										class="recharts-curve recharts-area-area"
										:name="area.series.label"
										stroke="none"
										:stroke-width="USAGE_CHART_LAYOUT.strokeWidth"
										:fill="`url(#${usageChartGradientId(headingId, area.series.key)})`"
										fill-opacity="0.6"
										:d="area.areaPath"
									/>
									<path
										class="recharts-curve recharts-area-curve"
										:name="area.series.label"
										:stroke="area.series.colorVar"
										:stroke-width="USAGE_CHART_LAYOUT.strokeWidth"
										fill-opacity="0.6"
										fill="none"
										:d="area.linePath"
									/>
								</g>
								<g
									v-for="bar in frame?.bars ?? []"
									:key="bar.series.key"
									class="recharts-layer recharts-bar"
								>
									<g class="recharts-layer recharts-bar-rectangles">
										<g
											v-for="segment in bar.bars"
											:key="segment.index"
											class="recharts-layer recharts-bar-rectangle"
										>
											<path
												class="recharts-rectangle"
												:name="bar.series.label"
												:fill="bar.series.colorVar"
												:d="segment.path"
											/>
										</g>
									</g>
								</g>
								<template v-for="area in geometry.areas" :key="area.series.key">
									<g
										v-if="area.dots.length > 0"
										class="recharts-layer recharts-area-dots"
									>
										<circle
											v-for="dot in area.dots"
											:key="dot.key"
											class="recharts-dot recharts-area-dot"
											:cx="dot.cx"
											:cy="dot.cy"
											:r="dot.r"
											:fill="dot.color"
											stroke-width="0"
										/>
									</g>
								</template>
								<path
									v-if="cursor?.type === 'line'"
									class="recharts-curve recharts-tooltip-cursor"
									:stroke="'var(--senly-color-border-strong, #82828a)'"
									stroke-width="1"
									fill="none"
									pointer-events="none"
									:d="`M${cursor.x1},${cursor.y1}L${cursor.x2},${cursor.y2}`"
								/>
								<g
									v-for="dot in activeDots"
									:key="dot.key"
									class="recharts-layer recharts-active-dot"
								>
									<circle
										class="recharts-dot"
										:cx="dot.cx"
										:cy="dot.cy"
										:r="dot.r"
										:fill="dot.color"
										stroke="#fff"
										stroke-width="0"
									/>
								</g>
								<g
									class="recharts-layer recharts-cartesian-axis recharts-xAxis xAxis"
								>
									<g class="recharts-cartesian-axis-ticks">
										<g
											v-for="tick in geometry.xTicks"
											:key="tick.index"
											class="recharts-layer recharts-cartesian-axis-tick"
										>
											<text
												:x="tick.labelX"
												:y="tick.labelY"
												stroke="none"
												:font-size="USAGE_CHART_LAYOUT.fontSize"
												fill="#666"
												:text-anchor="USAGE_CHART_LAYOUT.xTickText.textAnchor"
												class="recharts-text recharts-cartesian-axis-tick-value"
											>
												<tspan
													:x="tick.labelX"
													:dy="USAGE_CHART_LAYOUT.xTickText.dy"
												>
													{{ tick.label }}
												</tspan>
											</text>
										</g>
									</g>
								</g>
								<g
									class="recharts-layer recharts-cartesian-axis recharts-yAxis yAxis"
								>
									<g class="recharts-cartesian-axis-ticks">
										<g
											v-for="tick in geometry.yTicks"
											:key="tick.value"
											class="recharts-layer recharts-cartesian-axis-tick"
										>
											<text
												:x="tick.labelX"
												:y="tick.labelY"
												stroke="none"
												:font-size="USAGE_CHART_LAYOUT.fontSize"
												fill="#666"
												:text-anchor="USAGE_CHART_LAYOUT.yTickText.textAnchor"
												class="recharts-text recharts-cartesian-axis-tick-value"
											>
												<tspan
													:x="tick.labelX"
													:dy="USAGE_CHART_LAYOUT.yTickText.dy"
												>
													{{ tick.label }}
												</tspan>
											</text>
										</g>
									</g>
								</g>
							</svg>
						</div>
					</div>
				</div>
			</ChartContainer>
		</div>
	</section>
</template>
