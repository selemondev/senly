<script setup lang="ts">
import type {
	CustomerPortalCustomer,
	CustomerPortalNavItem,
	CustomerPortalSection,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import type { FunctionalComponent } from "vue";

import {
	AccountIcon,
	AgentIcon,
	ChevronRightIcon,
	InvoiceIcon,
	KeyIcon,
	OverviewIcon,
	PaymentIcon,
	PlansIcon,
	UsageIcon,
} from "./customer-portal-icons";
import PortalIdentity from "./PortalIdentity.vue";

defineProps<{
	items: readonly CustomerPortalNavItem[];
	label: string;
	active: CustomerPortalSection;
	customer?: CustomerPortalCustomer;
}>();

const emit = defineEmits<{ select: [section: CustomerPortalSection] }>();

const sectionIcons = {
	overview: OverviewIcon,
	plans: PlansIcon,
	"payment-methods": PaymentIcon,
	invoices: InvoiceIcon,
	usage: UsageIcon,
	access: KeyIcon,
	agents: AgentIcon,
	account: AccountIcon,
} satisfies Record<CustomerPortalSection, FunctionalComponent>;
</script>

<template>
	<nav :aria-label="label" class="senly-customer-portal__nav-wrap">
		<ul class="senly-customer-portal__nav">
			<li v-for="item in items" :key="item.id">
				<Button
					variant="ghost"
					class="senly-customer-portal__nav-item"
					:class="{
						'senly-customer-portal__profile': item.id === 'account' && customer,
					}"
					:aria-label="
						item.id === 'account' && customer ? item.label : undefined
					"
					:aria-current="item.id === active ? 'page' : undefined"
					@click="emit('select', item.id)"
				>
					<component :is="sectionIcons[item.id]" /><span>{{ item.label }}</span>
					<template v-if="item.id === 'account' && customer">
						<PortalIdentity :customer="customer" />
						<ChevronRightIcon />
					</template>
				</Button>
			</li>
		</ul>
	</nav>
</template>
