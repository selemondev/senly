<script setup lang="ts">
import type { VNode } from "vue";
import {
	Comment,
	Fragment,
	isVNode,
	onScopeDispose,
	shallowRef,
	Text,
} from "vue";

import { writeClipboard } from "../../lib/clipboard";
import Button from "./Button.vue";
import { showCopyFailed, useToastSlot } from "./copy";
import { CheckIcon, CopyIcon } from "./icons";

const COPIED_MS = 1600;

export interface CopyButtonProps {
	value: string | (() => string);
	subject: string;
	variant?: "ghost" | "secondary" | "outline";
	size?: "xs" | "sm";
	iconPlacement?: "start" | "end";
	class?: string;
	title?: string;
	ariaLabel?: string;
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<CopyButtonProps>(), {
	variant: "ghost",
	size: "xs",
	iconPlacement: "start",
	class: undefined,
	title: undefined,
	ariaLabel: undefined,
});
const emit = defineEmits<{ click: [event: MouseEvent] }>();
const slots = defineSlots<{ default?: () => VNode[] }>();

const slot = useToastSlot();
const copied = shallowRef(false);
let timer = 0;
let alive = true;

onScopeDispose(() => {
	alive = false;
	window.clearTimeout(timer);
});

function hasContent(nodes: VNode[]): boolean {
	return nodes.some((node) => {
		if (node.type === Comment) return false;
		if (node.type === Text) return node.children !== "";
		if (node.type === Fragment && Array.isArray(node.children))
			return hasContent(node.children.filter(isVNode));
		return true;
	});
}

function labelled(): boolean {
	return hasContent(slots.default?.() ?? []);
}

function onClick(event: MouseEvent) {
	emit("click", event);
	if (event.defaultPrevented) return;
	const subject = props.subject;
	const text = props.value instanceof Function ? props.value() : props.value;
	void writeClipboard(text).then((ok) => {
		if (!ok) showCopyFailed(subject, slot);
		if (!alive) return;
		window.clearTimeout(timer);
		copied.value = ok;
		if (ok)
			timer = window.setTimeout(() => {
				copied.value = false;
			}, COPIED_MS);
	});
}
</script>

<template>
	<Button
		:variant="variant"
		:size="labelled() ? size : `icon-${size}`"
		:aria-label="ariaLabel ?? (labelled() ? undefined : `Copy ${subject}`)"
		:data-copied="copied ? 'true' : undefined"
		:class="props.class"
		:title="title"
		@click="onClick"
	>
		<span
			v-if="iconPlacement === 'start'"
			class="senly-copy-swap"
			data-icon="inline-start"
			aria-hidden="true"
		>
			<CopyIcon class="senly-copy-swap__copy" />
			<CheckIcon class="senly-copy-swap__check" />
		</span>
		<slot />
		<span
			v-if="iconPlacement === 'end'"
			class="senly-copy-swap"
			data-icon="inline-end"
			aria-hidden="true"
		>
			<CopyIcon class="senly-copy-swap__copy" />
			<CheckIcon class="senly-copy-swap__check" />
		</span>
	</Button>
	<span role="status" class="senly-copy-button__status">{{
		copied ? `Copied ${subject}` : ""
	}}</span>
</template>
