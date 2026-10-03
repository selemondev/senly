<script setup lang="ts">
import SectionHeading from "./SectionHeading.vue";

const cells = [
	{
		label: "@senly/webhooks",
		title: "Webhooks",
		body: "Hear about every change as it happens, and resend any event with one click.",
	},
	{
		label: "@senly/email",
		title: "Emails",
		body: "Invoices, receipts and reminders, sent through the email provider you already use.",
	},
	{
		label: "@senly/schema",
		title: "Schema",
		body: "Define your tables once in TypeScript and run them on Postgres or MySQL.",
	},
	{
		label: "@senly/ui",
		title: "UI components",
		body: "Accessible React components for your billing screens, themed to your brand.",
	},
	{
		label: "@senly/core",
		title: "API reference",
		body: "An up-to-date reference for your billing API, generated for you.",
	},
	{
		label: "@senly/core",
		title: "Agent payments",
		body: "Let AI agents buy for your customers, within limits they approve.",
	},
];
</script>

<template>
	<section class="wrapper wrapper--ticks border-t">
		<div class="px-5 sm:px-10 py-14 lg:py-24">
			<SectionHeading
				eyebrow="Batteries included"
				title="Everything around billing,"
				continuation="already built."
			/>
		</div>
		<ul class="cells grid border-t border-nickel md:grid-cols-2 lg:grid-cols-3">
			<li
				v-for="cell in cells"
				:key="cell.title"
				class="flex flex-col gap-3 p-5 sm:p-10"
			>
				<p class="font-mono text-xs text-(--color-brand)">{{ cell.label }}</p>
				<h3 class="text-xl md:text-2xl md:leading-7 tracking-normal text-white">
					{{ cell.title }}
				</h3>
				<p class="max-w-[24rem] text-pretty">{{ cell.body }}</p>
			</li>
		</ul>
	</section>
</template>

<style scoped>
/* Hairline cells: each internal edge drawn once, outer edges left to the wrapper and the next section. */
.cells > li {
	border-color: var(--color-nickel);
}

.cells > li:not(:last-child) {
	border-bottom-width: 1px;
}

@media (min-width: 48rem) {
	.cells > li:nth-child(odd) {
		border-right-width: 1px;
	}

	.cells > li:nth-last-child(-n + 2) {
		border-bottom-width: 0;
	}
}

@media (min-width: 64rem) {
	.cells > li:not(:nth-child(3n)) {
		border-right-width: 1px;
	}

	.cells > li:nth-child(3n) {
		border-right-width: 0;
	}

	.cells > li:not(:nth-last-child(-n + 3)) {
		border-bottom-width: 1px;
	}

	.cells > li:nth-last-child(-n + 3) {
		border-bottom-width: 0;
	}
}
</style>
