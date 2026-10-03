<script setup lang="ts">
import senlyMark from "../assets/senly-mark.svg";
</script>

<template>
	<section class="wrapper wrapper--ticks border-t py-14 lg:py-24 px-5 sm:px-10">
		<div
			class="grid gap-5 lg:gap-x-8 lg:grid-cols-[minmax(0,28rem)_minmax(0,32rem)] lg:justify-between lg:items-center"
		>
			<div class="flex flex-col gap-3">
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
			<p class="text-pretty text-white/70">
				Every team rebuilds checkout, renewals and receipts from scattered blog
				posts, and every rebuild misses something. Senly is the complete system,
				as a library you add to your app.
			</p>
		</div>
	</section>
</template>
