<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";

const props = defineProps<{
	command: string;
	label: string;
}>();

const STATUS_MS = 1500;
const MESSAGES = { idle: "", copied: "Copied", failed: "Copy failed" } as const;

const status = ref<keyof typeof MESSAGES>("idle");
let statusTimer: ReturnType<typeof setTimeout> | undefined;

function reset() {
	clearTimeout(statusTimer);
	status.value = "idle";
}

watch(() => props.command, reset);
onBeforeUnmount(() => clearTimeout(statusTimer));

async function copy() {
	let result: keyof typeof MESSAGES;
	try {
		await navigator.clipboard.writeText(props.command);
		result = "copied";
	} catch {
		result = "failed";
	}
	status.value = result;
	clearTimeout(statusTimer);
	statusTimer = setTimeout(() => {
		status.value = "idle";
	}, STATUS_MS);
}
</script>

<template>
	<div class="flex items-center gap-3 py-2 pl-4 pr-2">
		<span
			class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-sm text-white"
		>
			<span aria-hidden="true" class="select-none text-white/70">$ </span
			>{{ command }}
		</span>
		<button
			type="button"
			class="command-copy grid size-8 shrink-0 place-items-center rounded-md text-white/70 hover:bg-white/10 hover:text-white"
			:aria-label="label"
			@click="copy"
		>
			<svg
				v-if="status === 'copied'"
				aria-hidden="true"
				class="size-4 text-(--color-brand)"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d="M20 6 9 17l-5-5" />
			</svg>
			<svg
				v-else
				aria-hidden="true"
				class="size-4"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<rect width="14" height="14" x="8" y="8" rx="2" />
				<path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
			</svg>
		</button>
		<span class="sr-only" aria-live="polite">{{ MESSAGES[status] }}</span>
	</div>
</template>

<style scoped>
.command-copy {
	transition-property: color, background-color;
	transition-duration: 150ms;
}

.command-copy:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: 2px;
}
</style>
