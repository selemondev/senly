<script setup lang="ts">
import { computed } from "vue";

import senlyMark from "../assets/senly-mark.svg";

const props = defineProps<{
	notification: { app: string; text: string } | null;
}>();

const label = computed(() =>
	props.notification
		? `Phone lock screen showing a notification from ${props.notification.app}: ${props.notification.text}`
		: "Phone lock screen",
);
</script>

<template>
	<div
		role="img"
		:aria-label="label"
		class="relative aspect-[1/2] w-[min(100%,280px)] shrink-0"
	>
		<span
			class="absolute left-0 top-[19%] h-[5%] w-1 rounded-l-sm border-2 border-r-0 border-nickel"
		/>
		<span
			class="absolute left-0 top-[27%] h-[9%] w-1 rounded-l-sm border-2 border-r-0 border-nickel"
		/>
		<span
			class="absolute left-0 top-[38%] h-[9%] w-1 rounded-l-sm border-2 border-r-0 border-nickel"
		/>
		<span
			class="absolute right-0 top-[30%] h-[13%] w-1 rounded-r-sm border-2 border-l-0 border-nickel"
		/>

		<div
			class="absolute inset-y-0 inset-x-1 rounded-[44px] border-2 border-nickel bg-primary p-[7px]"
		>
			<div
				class="relative h-full overflow-hidden rounded-[36px] border border-nickel/70 bg-[#1c1d24]"
			>
				<div
					class="absolute left-1/2 top-3 flex h-6 w-[34%] -translate-x-1/2 items-center rounded-full border border-nickel px-2"
				>
					<span class="size-2.5 rounded-full border border-nickel" />
				</div>

				<p
					class="absolute inset-x-0 top-[15%] text-center font-sans text-[64px] font-extralight leading-none tracking-tight tabular-nums text-white/40"
				>
					9:41
				</p>

				<Transition name="notify">
					<div
						v-if="props.notification"
						:key="props.notification.text"
						class="absolute inset-x-2.5 top-[58%] flex items-center gap-3 rounded-2xl bg-[#26272f] p-3 shadow-lg shadow-black/30"
					>
						<span
							class="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-[#3a3b45]"
						>
							<img
								:src="senlyMark"
								alt=""
								width="24"
								height="15"
								class="w-6 brightness-0 invert opacity-90"
							/>
						</span>
						<span class="flex min-w-0 flex-col gap-0.5">
							<span class="text-sm font-medium leading-tight text-white">{{
								props.notification.app
							}}</span>
							<span class="text-[13px] leading-snug text-white/70">{{
								props.notification.text
							}}</span>
						</span>
					</div>
				</Transition>

				<span
					class="absolute bottom-[6%] left-[13%] flex size-11 items-center justify-center rounded-full border border-nickel text-white/50"
				>
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						class="size-5"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="M8 3h8v3l-2 4v10a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V10L8 6z" />
						<path d="M8 6h8" />
						<path d="M12 13v2" />
					</svg>
				</span>
				<span
					class="absolute bottom-[6%] right-[13%] flex size-11 items-center justify-center rounded-full border border-nickel text-white/50"
				>
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						class="size-5"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path
							d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"
						/>
						<circle cx="12" cy="12.5" r="3.5" />
					</svg>
				</span>
			</div>
		</div>
	</div>
</template>

<style scoped>
.notify-enter-active {
	transition:
		opacity 250ms ease-out,
		transform 250ms ease-out;
}

.notify-leave-active {
	display: none;
}

.notify-enter-from {
	opacity: 0;
	transform: translateY(8px);
}

@media (prefers-reduced-motion: reduce) {
	.notify-enter-active {
		transition: none;
	}
}
</style>
