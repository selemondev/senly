<script setup lang="ts">
import {
	CustomerPortal,
	type CustomerPortalInvoice,
	type CustomerPortalSubscription,
} from "@senlys/vue";

const customer = { name: "Amani Otieno", email: "amani@acme.co.ke" };

const subscription: CustomerPortalSubscription = {
	planName: "Pro",
	status: "active",
	amount: 2500,
	interval: "month",
	renewsOn: "Nov 1, 2026",
};

const invoices: CustomerPortalInvoice[] = [
	{
		id: "inv_47",
		number: "ACME-0047",
		date: "Oct 1",
		amount: 2500,
		status: "open",
	},
	{
		id: "inv_46",
		number: "ACME-0046",
		date: "Sep 1",
		amount: 2500,
		status: "paid",
	},
];

const post = (path: string) => fetch(path, { method: "POST" });
const cancelSubscription = () => post("/api/subscription/cancel");
const payInvoice = (id: string) => post(`/api/invoices/${id}/pay`);
</script>

<template>
	<CustomerPortal
		:customer="customer"
		:subscription="subscription"
		:invoices="invoices"
		:format="{ style: 'currency', currency: 'KES', maximumFractionDigits: 0 }"
		locales="en-KE"
		@cancel-subscription="cancelSubscription"
		@pay-invoice="payInvoice"
	/>
</template>
