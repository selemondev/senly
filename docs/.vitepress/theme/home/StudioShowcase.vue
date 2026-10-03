<script setup lang="ts">
import { ref } from "vue";

import CommandChip from "./CommandChip.vue";
import SectionHeading from "./SectionHeading.vue";
import { useRovingTabs } from "./useRovingTabs";

const SCREENS = [
	{
		id: "events",
		label: "Events",
		src: "/home/studio-events.webp",
		alt: "Senly Studio showing a list of billing events such as customers created, invoices paid and payments succeeded",
	},
	{
		id: "webhooks",
		label: "Webhooks",
		src: "/home/studio-webhooks.webp",
		alt: "Senly Studio showing webhook deliveries to each endpoint with their status and response code",
	},
	{
		id: "usage",
		label: "Usage",
		src: "/home/studio-usage.webp",
		alt: "Senly Studio showing usage meters for SMS sent and API calls, with how each one is counted and whether it is active",
	},
	{
		id: "palette",
		label: "Command palette",
		src: "/home/studio-palette.webp",
		alt: "Senly Studio command palette open over the usage page, listing shortcuts to every page",
	},
] as const;

type ScreenId = (typeof SCREENS)[number]["id"];

const COMMAND = "npx senly-studio";
const PANEL_ID = "senly-studio-panel";

const selected = ref<ScreenId>(SCREENS[0].id);
// Hidden lazy images never load, so once the visible one has, fetch the rest before a tab switch.
const preload = ref(false);

const tabId = (id: ScreenId) => `senly-studio-tab-${id}`;

const { tabs, onKeydown } = useRovingTabs(SCREENS.length, (index) => {
	selected.value = SCREENS[index].id;
});
</script>

<template>
	<section class="wrapper wrapper--ticks border-t">
		<div
			class="grid gap-8 px-5 py-14 sm:px-10 lg:py-24 xl:grid-cols-2 xl:items-end xl:gap-x-16"
		>
			<SectionHeading
				eyebrow="Studio"
				title="See every customer, invoice and payment"
				continuation="without building a dashboard."
			/>
			<div class="flex flex-col items-start gap-5">
				<p class="max-w-xl text-pretty text-white/70">
					Run one command and Studio opens your billing data in the browser.
					Browse usage, follow events as they happen and check every webhook
					delivery.
				</p>
				<CommandChip
					class="max-w-full rounded-lg border border-nickel bg-[#0e0e12]"
					:command="COMMAND"
					label="Copy Studio command"
				/>
			</div>
		</div>

		<div
			class="studio-stage border-t border-nickel px-5 py-10 sm:px-10 lg:py-14"
		>
			<div class="mx-auto max-w-5xl">
				<div
					role="tablist"
					aria-label="Studio screens"
					class="mb-5 flex flex-wrap gap-2"
				>
					<button
						v-for="(screen, index) in SCREENS"
						:id="tabId(screen.id)"
						:key="screen.id"
						:ref="(el) => (tabs[index] = el as HTMLButtonElement | null)"
						type="button"
						role="tab"
						class="studio-tab rounded-full border px-3.5 py-1.5 text-sm"
						:class="
							screen.id === selected
								? 'border-(--color-brand) bg-(--color-brand)/10 text-white'
								: 'border-nickel text-white/70 hover:border-white/30 hover:text-white'
						"
						:aria-selected="screen.id === selected"
						:aria-controls="PANEL_ID"
						:tabindex="screen.id === selected ? 0 : -1"
						@click="selected = screen.id"
						@keydown="onKeydown($event, index)"
					>
						{{ screen.label }}
					</button>
				</div>

				<div
					:id="PANEL_ID"
					role="tabpanel"
					:aria-labelledby="tabId(selected)"
					tabindex="0"
					class="studio-panel overflow-hidden rounded-xl border border-nickel bg-[#0e0e12]"
				>
					<div
						aria-hidden="true"
						class="flex items-center gap-1.5 border-b border-nickel px-4 py-3"
					>
						<span class="size-2.5 rounded-full bg-white/15" />
						<span class="size-2.5 rounded-full bg-white/15" />
						<span class="size-2.5 rounded-full bg-white/15" />
					</div>
					<img
						v-for="screen in SCREENS"
						v-show="screen.id === selected"
						:key="screen.id"
						:src="screen.src"
						:alt="screen.alt"
						width="1440"
						height="900"
						:loading="preload ? 'eager' : 'lazy'"
						@load="preload = true"
						decoding="async"
						class="block aspect-[16/10] h-auto w-full"
					/>
				</div>
			</div>
		</div>
	</section>
</template>

<style scoped>
.studio-stage {
	background: radial-gradient(
		70% 60% at 50% 100%,
		color-mix(in srgb, var(--color-brand) 18%, transparent),
		transparent 70%
	);
}

.studio-tab {
	transition-property: color, background-color, border-color;
	transition-duration: 150ms;
}

.studio-tab:focus-visible,
.studio-panel:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: 2px;
}
</style>
