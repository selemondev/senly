<script setup lang="ts">
import SectionHeading from "./SectionHeading.vue";

type IconId = "card" | "cycle" | "meter" | "seats" | "invoice" | "key";

const models: { icon: IconId; title: string; body: string }[] = [
	{
		icon: "card",
		title: "One-time payments",
		body: "Take a single payment and know the moment it lands.",
	},
	{
		icon: "cycle",
		title: "Subscriptions",
		body: "Recurring plans with trials, upgrades, pauses and proration built in.",
	},
	{
		icon: "meter",
		title: "Usage billing",
		body: "Meter API calls, messages or compute and bill exactly what was used.",
	},
	{
		icon: "seats",
		title: "Seats",
		body: "Charge per seat and add or remove them as teams change.",
	},
	{
		icon: "invoice",
		title: "Invoices",
		body: "Send invoices and collect them, with reminders before and after they're due.",
	},
	{
		icon: "key",
		title: "Entitlements",
		body: "Unlock features, credits, license keys or downloads the moment payment clears.",
	},
];

const extras = [
	"Payment links",
	"Discounts",
	"Refunds",
	"Tax",
	"Customer portal",
	"Receipts",
];
</script>

<template>
	<section class="wrapper wrapper--ticks border-t">
		<div class="px-5 sm:px-10 py-14 lg:py-24">
			<SectionHeading
				eyebrow="Billing"
				title="Every way you charge."
				continuation="One API, any pricing model."
			/>
		</div>
		<!-- Cells draw right/bottom hairlines; the -1px overhang is clipped so outer edges never double the wrapper's own borders. -->
		<div class="border-t border-nickel overflow-hidden">
			<ul
				class="grid sm:grid-cols-2 lg:grid-cols-3 -mr-px -mb-px list-none p-0 m-0"
			>
				<li
					v-for="model in models"
					:key="model.title"
					class="flex flex-col gap-3 p-5 sm:p-10 border-r border-b border-nickel"
				>
					<svg
						aria-hidden="true"
						width="20"
						height="20"
						viewBox="0 0 24 24"
						fill="none"
						stroke="var(--color-brand)"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="shrink-0"
					>
						<template v-if="model.icon === 'card'">
							<rect x="3" y="5.5" width="18" height="13" rx="2" />
							<path d="M3 10h18M7 15h3" />
						</template>
						<template v-else-if="model.icon === 'cycle'">
							<path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9" />
							<path d="M18.5 3v4.2h-4.2M5.5 21v-4.2h4.2" />
						</template>
						<template v-else-if="model.icon === 'meter'">
							<path d="M4 20V4M4 20h16" />
							<path d="M8 16v-3M12 16V9M16 16v-6M20 16V6" />
						</template>
						<template v-else-if="model.icon === 'seats'">
							<circle cx="9" cy="8" r="3.5" />
							<path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
							<path
								d="M15.5 4.7a3.5 3.5 0 0 1 0 6.6M18 14.2a6.5 6.5 0 0 1 3.5 5.8"
							/>
						</template>
						<template v-else-if="model.icon === 'invoice'">
							<path d="M6 3h8.5L19 7.5V21H6z" />
							<path d="M14 3v5h5M9 12h6M9 16h6" />
						</template>
						<template v-else>
							<circle cx="8" cy="15" r="4.5" />
							<path d="M11.2 11.8 20 3M17 6l2.5 2.5M14.5 8.5 16.5 10.5" />
						</template>
					</svg>
					<h3 class="text-white text-lg tracking-normal">{{ model.title }}</h3>
					<p class="text-white/70 text-base text-pretty">{{ model.body }}</p>
				</li>
			</ul>
		</div>
		<div class="border-t border-nickel px-5 sm:px-10 py-6 sm:py-8">
			<ul
				class="checkmark-list flex-row flex-wrap gap-x-8 gap-y-3 p-0 m-0"
				aria-label="Also included"
			>
				<li v-for="extra in extras" :key="extra">{{ extra }}</li>
			</ul>
		</div>
	</section>
</template>
