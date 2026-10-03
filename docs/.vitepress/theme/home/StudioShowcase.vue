<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";

import SectionHeading from "./SectionHeading.vue";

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
		alt: "Senly Studio showing usage meters for SMS sent and API calls, with their status and aggregation",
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
const COPIED_MS = 1500;
const PANEL_ID = "senly-studio-panel";

const selected = ref<ScreenId>(SCREENS[0].id);
const copied = ref(false);
// Hidden lazy images never load, so once the visible one has, fetch the rest before a tab switch.
const preload = ref(false);
const tabs: (HTMLButtonElement | null)[] = [];
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

const tabId = (id: ScreenId) => `senly-studio-tab-${id}`;

onBeforeUnmount(() => clearTimeout(copiedTimer));

function onKeydown(event: KeyboardEvent, index: number) {
	const last = SCREENS.length - 1;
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
	selected.value = SCREENS[next].id;
	nextTick(() => tabs[next]?.focus());
}

async function copy() {
	try {
		await navigator.clipboard.writeText(COMMAND);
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
	<section class="wrapper wrapper--ticks border-t">
		<div
			class="grid gap-8 px-5 py-14 sm:px-10 lg:grid-cols-2 lg:items-end lg:gap-x-16 lg:py-24"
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
				<div
					class="flex max-w-full items-center gap-3 rounded-lg border border-nickel bg-[#0e0e12] py-2 pl-4 pr-2"
				>
					<span
						class="min-w-0 overflow-x-auto whitespace-nowrap font-mono text-sm text-white"
					>
						<span aria-hidden="true" class="select-none text-white/70">$ </span
						>{{ COMMAND }}
					</span>
					<button
						type="button"
						class="studio-copy grid size-8 shrink-0 place-items-center rounded-md text-white/70 hover:bg-white/10 hover:text-white"
						aria-label="Copy Studio command"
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
							<path
								d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"
							/>
						</svg>
					</button>
					<span class="sr-only" aria-live="polite">{{
						copied ? "Copied" : ""
					}}</span>
				</div>
			</div>
		</div>

		<div
			class="studio-stage border-t border-nickel px-5 py-10 sm:px-10 lg:py-14"
		>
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

.studio-tab,
.studio-copy {
	transition-property: color, background-color, border-color;
	transition-duration: 150ms;
}

.studio-tab:focus-visible,
.studio-copy:focus-visible,
.studio-panel:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
	.studio-tab,
	.studio-copy {
		transition: none;
	}
}
</style>
