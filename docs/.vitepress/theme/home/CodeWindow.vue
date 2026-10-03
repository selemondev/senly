<script setup lang="ts">
import { computed, ref, watch } from "vue";

import type { CodeLine } from "./home.data";

const props = defineProps<{
	filename: string;
	label: string;
	lines: CodeLine[];
	flash?: number[];
}>();

const gutter = computed(() => `${String(props.lines.length).length}ch`);
const flashed = computed(() => new Set(props.flash ?? []));

// Re-keying flashed rows remounts them, which restarts the tint animation on every change.
const generation = ref(0);
watch(
	() => props.flash,
	() => generation.value++,
);
</script>

<template>
	<div class="min-w-0 rounded-xl border border-nickel bg-[#0e0e12]">
		<div
			class="grid grid-cols-[1fr_auto_1fr] items-center border-b border-nickel px-4 py-3"
		>
			<div class="flex gap-1.5" aria-hidden="true">
				<span class="size-2.5 rounded-full bg-nickel" />
				<span class="size-2.5 rounded-full bg-nickel" />
				<span class="size-2.5 rounded-full bg-nickel" />
			</div>
			<span class="font-mono text-xs text-grey">{{ filename }}</span>
		</div>
		<pre
			class="code-window__pre overflow-x-auto py-4 font-mono text-[13px] leading-6 text-[#e1e4e8]"
			role="region"
			tabindex="0"
			:aria-label="label"
		><code class="block w-max min-w-full"><span
			v-for="(line, i) in lines"
			:key="flashed.has(i) ? `${i}-${generation}` : i"
			class="flex h-6 pr-4"
			:class="{ 'code-window__flash': flashed.has(i) }"
		><span
			class="shrink-0 select-none pr-4 pl-4 text-right tabular-nums text-grey"
			:style="{ width: `calc(${gutter} + 2rem)` }"
			aria-hidden="true"
		>{{ i + 1 }}</span><span
			><span
				v-for="(token, j) in line"
				:key="j"
				:style="{ color: token.color }"
			>{{ token.content }}</span></span></span></code></pre>
	</div>
</template>

<style scoped>
.code-window__pre:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: 2px;
}

/* The marketing layout styles every <code> as an inline chip (outline, padding, 16px). */
.code-window__pre code {
	padding: 0;
	outline: none;
	border-radius: 0;
	font-size: inherit;
	line-height: inherit;
	color: inherit;
	background: none;
}

.code-window__flash {
	animation: code-window-flash 600ms ease-out;
}

@keyframes code-window-flash {
	from {
		background-color: color-mix(in srgb, var(--color-brand) 14%, transparent);
	}
	to {
		background-color: transparent;
	}
}

@media (prefers-reduced-motion: reduce) {
	.code-window__flash {
		animation: none;
	}
}
</style>
