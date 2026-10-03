<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";

const MANAGERS = [
	{ id: "npm", command: "npm i @senly/core" },
	{ id: "pnpm", command: "pnpm add @senly/core" },
	{ id: "yarn", command: "yarn add @senly/core" },
	{ id: "bun", command: "bun add @senly/core" },
] as const;

type ManagerId = (typeof MANAGERS)[number]["id"];

const STORAGE_KEY = "senly-pm";
const COPIED_MS = 1500;
const PANEL_ID = "senly-install-panel";

const selected = ref<ManagerId>("npm");
const copied = ref(false);
const tabs: (HTMLButtonElement | null)[] = [];
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

const command = computed(
	() =>
		MANAGERS.find((m) => m.id === selected.value)?.command ??
		MANAGERS[0].command,
);

const tabId = (id: ManagerId) => `senly-install-tab-${id}`;

function isManager(value: string | null): value is ManagerId {
	return MANAGERS.some((m) => m.id === value);
}

// localStorage is read after mount so the server render and hydration agree.
onMounted(() => {
	try {
		const saved = localStorage.getItem(STORAGE_KEY);
		if (isManager(saved)) selected.value = saved;
	} catch {}
});

onBeforeUnmount(() => clearTimeout(copiedTimer));

function select(id: ManagerId) {
	selected.value = id;
	copied.value = false;
	try {
		localStorage.setItem(STORAGE_KEY, id);
	} catch {}
}

function onKeydown(event: KeyboardEvent, index: number) {
	const last = MANAGERS.length - 1;
	let next: number;
	switch (event.key) {
		case "ArrowRight":
			next = index === last ? 0 : index + 1;
			break;
		case "ArrowLeft":
			next = index === 0 ? last : index - 1;
			break;
		case "Home":
			next = 0;
			break;
		case "End":
			next = last;
			break;
		default:
			return;
	}
	event.preventDefault();
	select(MANAGERS[next].id);
	nextTick(() => tabs[next]?.focus());
}

async function copy() {
	try {
		await navigator.clipboard.writeText(command.value);
	} catch {
		return;
	}
	copied.value = true;
	clearTimeout(copiedTimer);
	copiedTimer = setTimeout(() => {
		copied.value = false;
	}, COPIED_MS);
}
</script>

<template>
	<div class="w-full max-w-md rounded-lg border border-nickel bg-[#0e0e12]">
		<div
			role="tablist"
			aria-label="Package manager"
			class="flex gap-1 border-b border-nickel px-2"
		>
			<button
				v-for="(manager, index) in MANAGERS"
				:id="tabId(manager.id)"
				:key="manager.id"
				:ref="(el) => (tabs[index] = el as HTMLButtonElement | null)"
				type="button"
				role="tab"
				class="install-tab -mb-px border-b-2 px-2.5 py-2 font-mono text-sm"
				:class="
					manager.id === selected
						? 'border-(--color-brand) text-white'
						: 'border-transparent text-white/70 hover:text-white'
				"
				:aria-selected="manager.id === selected"
				:aria-controls="PANEL_ID"
				:tabindex="manager.id === selected ? 0 : -1"
				@click="select(manager.id)"
				@keydown="onKeydown($event, index)"
			>
				{{ manager.id }}
			</button>
		</div>
		<div
			:id="PANEL_ID"
			role="tabpanel"
			:aria-labelledby="tabId(selected)"
			class="flex items-center gap-3 py-2 pl-4 pr-2"
		>
			<span
				class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-sm text-white"
			>
				<span aria-hidden="true" class="select-none text-white/70">$ </span
				>{{ command }}
			</span>
			<button
				type="button"
				class="install-copy grid size-8 shrink-0 place-items-center rounded-md text-white/70 hover:bg-white/10 hover:text-white"
				aria-label="Copy install command"
				@click="copy"
			>
				<svg
					v-if="copied"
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
			<span class="sr-only" aria-live="polite">{{
				copied ? "Copied" : ""
			}}</span>
		</div>
	</div>
</template>

<style scoped>
.install-tab,
.install-copy {
	transition-property: color, background-color, border-color;
	transition-duration: 150ms;
}

.install-tab:focus-visible,
.install-copy:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
	.install-tab,
	.install-copy {
		transition: none;
	}
}
</style>
