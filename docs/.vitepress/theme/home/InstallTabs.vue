<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import CommandChip from "./CommandChip.vue";
import { useRovingTabs } from "./useRovingTabs";

const MANAGERS = [
	{ id: "npm", command: "npm i @senly/core" },
	{ id: "pnpm", command: "pnpm add @senly/core" },
	{ id: "yarn", command: "yarn add @senly/core" },
	{ id: "bun", command: "bun add @senly/core" },
] as const;

type ManagerId = (typeof MANAGERS)[number]["id"];

const STORAGE_KEY = "senly-pm";
const PANEL_ID = "senly-install-panel";

const selected = ref<ManagerId>("npm");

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

function select(id: ManagerId) {
	selected.value = id;
	try {
		localStorage.setItem(STORAGE_KEY, id);
	} catch {}
}

const { tabs, onKeydown } = useRovingTabs(MANAGERS.length, (index) =>
	select(MANAGERS[index].id),
);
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
		<CommandChip
			:id="PANEL_ID"
			role="tabpanel"
			:aria-labelledby="tabId(selected)"
			:command="command"
			label="Copy install command"
		/>
	</div>
</template>

<style scoped>
.install-tab {
	transition-property: color, background-color, border-color;
	transition-duration: 150ms;
}

.install-tab:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: 2px;
}
</style>
