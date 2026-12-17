<script setup lang="ts">
import type { SplitterPanelEmits, SplitterPanelProps } from "reka-ui";
import { SplitterPanel, useEmitAsProps } from "reka-ui";
import { computed, shallowRef, useTemplateRef, watchEffect } from "vue";

import type { PanelSize } from "./resizable";
import { parsePanelSize, toPanelUnit } from "./resizable";

export interface ResizablePanelProps extends Omit<
	SplitterPanelProps,
	"defaultSize" | "minSize" | "maxSize" | "collapsedSize" | "sizeUnit"
> {
	defaultSize?: PanelSize;
	minSize?: PanelSize;
	maxSize?: PanelSize;
	collapsedSize?: PanelSize;
}

const props = defineProps<ResizablePanelProps>();
const emits = defineEmits<SplitterPanelEmits>();
const listeners = useEmitAsProps(emits);

const sizes = computed(() => ({
	defaultSize: parsePanelSize(props.defaultSize),
	minSize: parsePanelSize(props.minSize),
	maxSize: parsePanelSize(props.maxSize),
	collapsedSize: parsePanelSize(props.collapsedSize),
}));
const unit = computed(() => {
	const { defaultSize, minSize, maxSize, collapsedSize } = sizes.value;
	return (defaultSize ?? minSize ?? maxSize ?? collapsedSize)?.unit ?? "%";
});
const mixed = computed(() =>
	Object.values(sizes.value).some((size) => size && size.unit !== unit.value),
);

const panel = useTemplateRef<InstanceType<typeof SplitterPanel>>("panel");
const groupSize = shallowRef<number>();

watchEffect((onCleanup) => {
	const element: unknown = panel.value?.$el;
	const group = element instanceof HTMLElement ? element.parentElement : null;
	if (!mixed.value || !group) return;
	const vertical = group.dataset.orientation === "vertical";
	const rect = group.getBoundingClientRect();
	groupSize.value = vertical ? rect.height : rect.width;
	const observer = new ResizeObserver(([entry]) => {
		if (entry)
			groupSize.value = vertical
				? entry.contentRect.height
				: entry.contentRect.width;
	});
	observer.observe(group);
	onCleanup(() => observer.disconnect());
});

const panelProps = computed(() => {
	const { defaultSize, minSize, maxSize, collapsedSize } = sizes.value;
	const size = groupSize.value;
	return {
		id: props.id,
		order: props.order,
		collapsible: props.collapsible,
		as: props.as,
		asChild: props.asChild,
		sizeUnit: unit.value,
		defaultSize: toPanelUnit(defaultSize, unit.value, size),
		minSize: toPanelUnit(minSize, unit.value, size),
		maxSize: toPanelUnit(maxSize, unit.value, size),
		collapsedSize: toPanelUnit(collapsedSize, unit.value, size),
	};
});

defineExpose({
	collapse: () => panel.value?.collapse(),
	expand: () => panel.value?.expand(),
	getSize: () => panel.value?.getSize(),
	isCollapsed: () => panel.value?.isCollapsed ?? false,
	resize: (size: PanelSize) => {
		const element: unknown = panel.value?.$el;
		const group = element instanceof HTMLElement ? element.parentElement : null;
		const rect = group?.getBoundingClientRect();
		const groupPixels =
			group?.dataset.orientation === "vertical" ? rect?.height : rect?.width;
		const next = toPanelUnit(parsePanelSize(size), unit.value, groupPixels);
		if (next !== undefined) panel.value?.resize(next);
	},
});
</script>

<template>
	<SplitterPanel
		ref="panel"
		v-slot="slotProps"
		v-bind="{ ...panelProps, ...listeners }"
	>
		<slot v-bind="slotProps" />
	</SplitterPanel>
</template>
