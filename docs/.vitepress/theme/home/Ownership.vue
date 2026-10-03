<script setup lang="ts">
import SectionHeading from "./SectionHeading.vue";

const columns = [
	{
		label: "Instead of a billing service",
		lines: [
			"Customers, invoices and payments live in your database.",
			"No fee on any payment.",
			"Runs wherever you host.",
		],
	},
	{
		label: "Instead of building it yourself",
		lines: [
			"Renewals, refunds and late payments are already handled.",
			"Custom rules become a plugin, not a fork.",
			"Billing stops being a system your team maintains.",
		],
	},
	{
		label: "Instead of a payments-only library",
		lines: [
			"Subscriptions, invoices, seats and entitlements, not just a charge.",
			"Fully typed, so mistakes show up in your editor.",
			"Works with the framework you already use.",
		],
	},
];
</script>

<template>
	<section class="wrapper wrapper--ticks border-t">
		<div class="px-5 sm:px-10 py-14 lg:py-24">
			<SectionHeading
				title="Your customers. Your database."
				continuation="No cut of your revenue."
				align="center"
			/>
		</div>
		<div
			class="grid border-t border-nickel divide-y divide-nickel md:grid-cols-3 md:divide-y-0 md:divide-x"
		>
			<div
				v-for="column in columns"
				:key="column.label"
				class="flex flex-col gap-5 p-5 sm:p-10"
			>
				<h3 class="font-mono text-xs uppercase tracking-wide text-white">
					<span
						v-for="(part, i) in column.label.split(/(\S+-\S+)/)"
						:key="i"
						:class="{ 'whitespace-nowrap': part.includes('-') }"
						>{{ part }}</span
					>
				</h3>
				<ul class="flex flex-col gap-3">
					<li
						v-for="line in column.lines"
						:key="line"
						class="flex gap-3 text-pretty md:text-base lg:text-lg"
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							stroke-width="1.75"
							stroke-linecap="round"
							stroke-linejoin="round"
							class="mt-[0.35em] size-4 shrink-0 text-(--color-brand)"
						>
							<path d="M3 8.5 6.5 12 13 4.5" />
						</svg>
						<span>{{ line }}</span>
					</li>
				</ul>
			</div>
		</div>
	</section>
</template>
