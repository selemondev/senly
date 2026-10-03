<script setup lang="ts">
import senlyMark from "../assets/senly-mark.svg";
</script>

<template>
	<section class="wrapper wrapper--ticks border-t py-14 lg:py-24 px-5 sm:px-10">
		<div
			class="why grid gap-5 lg:gap-x-8 lg:gap-y-0 lg:grid-cols-[minmax(0,28rem)_minmax(0,32rem)] lg:justify-between"
		>
			<div class="why-heading flex flex-col gap-3">
				<div class="flex items-center gap-3">
					<img :src="senlyMark" alt="" width="20" height="13" class="w-5" />
					<span
						class="font-mono text-xs font-medium uppercase tracking-wide text-white/70"
						>Why Senly</span
					>
				</div>
				<h2 class="text-white text-2xl md:text-[2.5rem] text-balance">
					Mobile money finally has a billing standard.
				</h2>
			</div>
			<p class="why-body text-pretty text-white/70">
				Every team rebuilds checkout, renewals and receipts from scattered blog
				posts, and every rebuild misses something. Senly is the complete system,
				as a library you add to your app.
			</p>
			<a
				href="/guide/why"
				class="why-link button w-fit mt-3 lg:mt-8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--color-brand)"
				>Read why Senly exists</a
			>
		</div>
	</section>
</template>

<style scoped>
.why {
	grid-template-areas: "heading" "body" "link";
}

.why-heading {
	grid-area: heading;
}

.why-body {
	grid-area: body;
}

.why-link {
	grid-area: link;
}

@media (min-width: 64rem) {
	.why {
		grid-template-areas: "heading body" "link body";
		align-items: start;
	}

	.why-body {
		align-self: center;
	}
}
</style>
