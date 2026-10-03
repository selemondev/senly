<script setup lang="ts">
import SectionHeading from "./SectionHeading.vue";

const points = [
	{
		title: "Charged once, every time",
		body: "A double tap or a dropped connection never becomes a second charge.",
	},
	{
		title: "Late payments still count",
		body: "Payments confirmed after the customer has left are still matched to the right order.",
	},
	{
		title: "A full history of every change",
		body: "Every payment, refund and plan change is recorded, so you can always answer \u201cwhat happened?\u201d",
	},
];
</script>

<template>
	<section class="wrapper wrapper--ticks border-t">
		<div
			class="px-5 sm:px-10 py-14 lg:py-24 flex flex-col lg:flex-row lg:justify-between lg:items-end gap-5 lg:gap-8"
		>
			<SectionHeading
				title="Every payment, accounted for."
				continuation="Even when the network isn't."
			/>
			<p class="lg:max-w-md text-pretty text-white/70">
				Customers are charged once. You're paid for every payment that goes
				through, even when confirmation arrives late or not at all.
			</p>
		</div>
		<ul
			class="grid md:grid-cols-3 border-t border-nickel divide-y md:divide-y-0 md:divide-x divide-nickel list-none p-0 m-0"
		>
			<li
				v-for="point in points"
				:key="point.title"
				class="flex flex-col gap-3 p-5 sm:p-10"
			>
				<h3 class="text-white text-lg tracking-normal">{{ point.title }}</h3>
				<p class="text-white/70 text-base text-pretty">{{ point.body }}</p>
			</li>
		</ul>
	</section>
</template>
