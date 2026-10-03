<script setup lang="ts">
import { computed, ref } from "vue";

import CodeWindow from "./CodeWindow.vue";
import { data } from "./home.data";
import { addedLineIndexes, buildPlaygroundLines } from "./playground";
import { PLUGIN_ORDER, type PluginId } from "./plugins";
import SectionHeading from "./SectionHeading.vue";

const cards: Record<PluginId, { title: string; line: string }> = {
	betterAuth: {
		title: "Better Auth",
		line: "Every signed-in user becomes a customer, automatically.",
	},
	github: {
		title: "GitHub",
		line: "Invite buyers to a private repository when they pay.",
	},
	discord: {
		title: "Discord",
		line: "Grant server roles as part of a purchase.",
	},
	slack: {
		title: "Slack",
		line: "Open a shared channel with every new customer.",
	},
	cloudflare: {
		title: "Local testing",
		line: "Test the full checkout on your laptop.",
	},
};

const enabled = ref<ReadonlySet<PluginId>>(new Set(["betterAuth", "github"]));
const lines = computed(() =>
	buildPlaygroundLines(data.playground, enabled.value),
);
const flash = ref<number[]>([]);

function toggle(id: PluginId) {
	const before = lines.value;
	const next = new Set(enabled.value);
	const adding = !next.delete(id);
	if (adding) next.add(id);
	enabled.value = next;
	flash.value = adding ? addedLineIndexes(before, lines.value) : [];
}
</script>

<template>
	<section class="wrapper wrapper--ticks border-t py-14 lg:py-24 px-5 sm:px-10">
		<div
			class="grid gap-10 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] xl:gap-12 xl:items-center"
		>
			<div class="flex min-w-0 flex-col gap-8">
				<SectionHeading
					eyebrow="Plugins"
					title="Add what you need."
					continuation="Write what you don't."
					lede="Plugins add new abilities to Senly without forking it. Turn one on to see how little changes."
				/>
				<div class="grid gap-3 sm:grid-cols-2">
					<button
						v-for="id in PLUGIN_ORDER"
						:key="id"
						type="button"
						:aria-pressed="enabled.has(id)"
						class="plugin-toggle flex items-start gap-3 rounded-xl border p-4 text-left"
						:class="
							enabled.has(id)
								? 'border-(--color-brand) bg-(--color-brand)/5'
								: 'border-nickel hover:border-grey'
						"
						@click="toggle(id)"
					>
						<span class="flex min-w-0 flex-1 flex-col gap-1">
							<span class="font-medium text-white">{{ cards[id].title }}</span>
							<span class="text-sm text-pretty text-white/70">{{
								cards[id].line
							}}</span>
						</span>
						<svg
							v-if="enabled.has(id)"
							aria-hidden="true"
							viewBox="0 0 16 16"
							class="mt-1 size-4 shrink-0 text-(--color-brand)"
							fill="none"
							stroke="currentColor"
							stroke-width="1.75"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M3 8.5l3.25 3.25L13 5" />
						</svg>
						<svg
							v-else
							aria-hidden="true"
							viewBox="0 0 16 16"
							class="mt-1 size-4 shrink-0 text-white/70"
							fill="none"
							stroke="currentColor"
							stroke-width="1.75"
							stroke-linecap="round"
						>
							<path d="M8 3v10M3 8h10" />
						</svg>
					</button>
				</div>
				<p class="text-sm text-pretty text-white/70">
					Need something custom? Write your own plugin, no fork required.
					<a
						href="/guide/using-plugins"
						class="plugin-link text-white underline decoration-(--color-brand) underline-offset-4"
						>Read the plugin guide</a
					>
				</p>
			</div>
			<div class="min-w-0">
				<CodeWindow filename="senly.ts" :lines="lines" :flash="flash" />
			</div>
		</div>
	</section>
</template>

<style scoped>
.plugin-toggle {
	transition-property: border-color, background-color;
	transition-duration: 200ms;
}

.plugin-toggle:focus-visible,
.plugin-link:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
	.plugin-toggle {
		transition: none;
	}
}
</style>
