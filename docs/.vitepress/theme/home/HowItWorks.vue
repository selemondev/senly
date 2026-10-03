<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import PhoneMockup from "./PhoneMockup.vue";
import SectionHeading from "./SectionHeading.vue";

const steps = [
	{
		title: "Create a product and price.",
		body: "One-time, recurring or metered, in a single call or from Studio.",
		notification: null,
	},
	{
		title: "Send your customer to checkout.",
		body: "Share a link or start checkout from your app.",
		notification: {
			app: "Acme",
			text: "Your Pro plan is ready. Tap to complete checkout.",
		},
	},
	{
		title: "Customer pays, access unlocks.",
		body: "The moment payment clears, features, credits or downloads are granted, and a receipt is on its way.",
		notification: { app: "Acme", text: "Payment received. Pro is now active." },
	},
];

const AUTOPLAY_MS = 4000;

const active = ref(0);
const section = ref<HTMLElement | null>(null);
const notification = computed(() => steps[active.value].notification);

let timer: ReturnType<typeof setInterval> | undefined;
let observer: IntersectionObserver | undefined;

function pause() {
	clearInterval(timer);
	timer = undefined;
}

function play() {
	if (timer) return;
	timer = setInterval(() => {
		active.value = (active.value + 1) % steps.length;
	}, AUTOPLAY_MS);
}

function stopAutoplay() {
	pause();
	observer?.disconnect();
	observer = undefined;
}

function select(index: number) {
	stopAutoplay();
	active.value = index;
}

onMounted(() => {
	if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
		active.value = steps.length - 1;
		return;
	}
	if (!section.value) return;
	// Low threshold: stacked below lg the section is taller than the viewport.
	observer = new IntersectionObserver(
		([entry]) => (entry.isIntersecting ? play() : pause()),
		{ threshold: 0.2 },
	);
	observer.observe(section.value);
});

onBeforeUnmount(stopAutoplay);
</script>

<template>
	<section
		ref="section"
		class="wrapper wrapper--ticks border-t grid lg:grid-cols-2"
	>
		<div class="flex flex-col lg:justify-center lg:py-24">
			<div class="px-5 sm:px-10 pt-14 pb-10 lg:pt-0">
				<SectionHeading title="Charge once." continuation="Unlock instantly." />
			</div>
			<ol class="flex flex-col">
				<li
					v-for="(step, index) in steps"
					:key="step.title"
					class="border-t border-nickel lg:last:border-b"
				>
					<button
						type="button"
						class="step group flex w-full cursor-pointer items-center gap-4 px-5 sm:px-10 py-5 text-left"
						:aria-current="index === active ? 'step' : undefined"
						@click="select(index)"
						@focus="stopAutoplay"
					>
						<span
							class="step-number flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums"
							:class="
								index === active
									? 'border-(--color-brand) bg-(--color-brand) text-primary'
									: 'border-nickel text-white/70'
							"
							aria-hidden="true"
							>{{ index + 1 }}</span
						>
						<span
							class="step-title text-base md:text-lg font-medium"
							:class="
								index === active
									? 'text-white'
									: 'text-white/70 group-hover:text-white'
							"
							>{{ step.title }}</span
						>
					</button>
					<div v-if="index === active" class="grid px-5 sm:px-10 pb-6 -mt-1">
						<p
							v-for="(sizer, sizerIndex) in steps"
							:key="sizer.title"
							class="col-start-1 row-start-1 pl-10 text-pretty text-white/70"
							:class="{ invisible: sizerIndex !== index }"
							:aria-hidden="sizerIndex !== index ? 'true' : undefined"
						>
							{{ sizer.body }}
						</p>
					</div>
				</li>
			</ol>
		</div>
		<div
			class="phone-grid flex items-center justify-center border-t border-nickel lg:border-t-0 lg:border-l px-5 py-14 sm:px-10 lg:py-20"
		>
			<PhoneMockup :notification="notification" />
		</div>
	</section>
</template>

<style scoped>
.step {
	outline: none;
}

/* Inset: the wrapper clips horizontal overflow, which would cut an outside ring. */
.step:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: -2px;
}

.step-number,
.step-title {
	transition:
		background-color 200ms ease-out,
		border-color 200ms ease-out,
		color 200ms ease-out;
}

.phone-grid {
	background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80'%3E%3Cpath d='M0 0.5H80M0.5 0V80' fill='none' stroke='%233B3440' stroke-dasharray='4 4'/%3E%3C/svg%3E");
	background-position: center;
}

@media (prefers-reduced-motion: reduce) {
	.step-number,
	.step-title {
		transition: none;
	}
}
</style>
