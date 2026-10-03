<script setup lang="ts">
import CodeWindow from "./CodeWindow.vue";
import { data } from "./home.data";
import InstallTabs from "./InstallTabs.vue";
import SectionHeading from "./SectionHeading.vue";
</script>

<template>
	<section
		class="wrapper wrapper--ticks grid w-full divide-y divide-nickel lg:grid-cols-2 lg:divide-x lg:divide-y-0"
	>
		<div
			class="flex min-w-0 flex-col justify-center gap-8 px-5 py-14 sm:px-10 lg:py-24"
		>
			<SectionHeading
				:level="1"
				title="Billing infrastructure for mobile money."
			/>
			<p class="max-w-[30rem] text-pretty text-lg text-white/70">
				Accept one-time payments, run subscriptions, bill for usage and unlock
				what customers paid for, from your own app and your own database.
			</p>
			<div class="flex flex-wrap items-center gap-5">
				<a href="/guide/" class="hero-action button button--primary w-fit">
					<span>Get started</span>
				</a>
				<a
					href="https://github.com/selemondev/senly"
					target="_blank"
					rel="noopener noreferrer"
					class="hero-action button w-fit"
				>
					View on GitHub
					<span class="sr-only">(opens in a new tab)</span>
				</a>
			</div>
			<InstallTabs />
		</div>
		<div
			class="hero-background flex min-h-[22rem] min-w-0 flex-col justify-center px-5 py-8 sm:min-h-[30rem] sm:px-10 sm:py-14"
		>
			<CodeWindow
				filename="senly.ts"
				label="Example: set up Senly and start a checkout"
				:lines="data.hero"
			/>
		</div>
	</section>
</template>

<style scoped>
.hero-background {
	background-image: url("@assets/rolldown/hero-background.jpg");
	background-size: cover;
	background-position: center;
}

.hero-action:focus-visible {
	outline: 2px solid var(--color-brand);
	outline-offset: 2px;
}
</style>
