<script setup lang="ts">
import {
	Checkout,
	type CheckoutPayment,
	type CheckoutStatus,
} from "@senly/vue";
import { onBeforeUnmount, ref } from "vue";

type PublicSession = {
	status: "OPEN" | "COMPLETE" | "EXPIRED";
	payment: { status: string } | null;
};

const props = defineProps<{ token: string }>();
const session = `/api/billing/checkout/sessions/public/${props.token}`;
const status = ref<CheckoutStatus>("idle");
const controller = new AbortController();
const { signal } = controller;
onBeforeUnmount(() => controller.abort());

function wait(ms: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", stop);
			resolve();
		}, ms);
		function stop() {
			clearTimeout(timer);
			reject(signal.reason);
		}
		if (signal.aborted) stop();
		else signal.addEventListener("abort", stop, { once: true });
	});
}

async function settled(): Promise<CheckoutStatus> {
	while (true) {
		await wait(2000);
		const res = await fetch(session, { signal });
		if (!res.ok) return "failed";
		const { status: state, payment }: PublicSession = await res.json();
		if (state === "COMPLETE") return "succeeded";
		if (
			state === "EXPIRED" ||
			payment?.status === "FAILED" ||
			payment?.status === "CANCELED"
		)
			return "failed";
	}
}

async function pay(payment: CheckoutPayment) {
	status.value = "processing";
	try {
		const res = await fetch(`${session}/pay`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ phone_number: payment.phoneNumber }),
			signal,
		});
		status.value = res.ok ? await settled() : "failed";
	} catch {
		status.value = "failed";
	}
}

function openDashboard() {
	window.location.assign("/dashboard");
}
</script>

<template>
	<Checkout
		:merchant="{ name: 'Acme' }"
		:product="{ name: 'Acme Pro' }"
		mode="subscription"
		:price="2500"
		price-note="per month"
		:total="2500"
		:format="{ style: 'currency', currency: 'KES', maximumFractionDigits: 0 }"
		locales="en-KE"
		:status="status"
		@pay="pay"
		@retry="status = 'idle'"
		@continue="openDashboard"
	/>
</template>
