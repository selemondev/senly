<script lang="ts">
	import {
		Checkout,
		type CheckoutPayment,
		type CheckoutStatus,
	} from "@senly/svelte";

	type PublicSession = {
		status: "OPEN" | "COMPLETE" | "EXPIRED";
		payment: { status: string } | null;
	};

	let { token }: { token: string } = $props();
	const session = $derived(`/api/billing/checkout/sessions/public/${token}`);
	let status = $state<CheckoutStatus>("idle");
	const controller = new AbortController();
	const { signal } = controller;
	$effect(() => () => controller.abort());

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
			if (state === "EXPIRED" || payment?.status === "FAILED" || payment?.status === "CANCELED")
				return "failed";
		}
	}

	async function pay(payment: CheckoutPayment) {
		status = "processing";
		try {
			const res = await fetch(`${session}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ phone_number: payment.phoneNumber }),
				signal,
			});
			status = res.ok ? await settled() : "failed";
		} catch {
			status = "failed";
		}
	}
</script>

<Checkout
	merchant={{ name: "Acme" }}
	product={{ name: "Acme Pro" }}
	mode="subscription"
	price={2500}
	priceNote="per month"
	total={2500}
	format={{ style: "currency", currency: "KES", maximumFractionDigits: 0 }}
	locales="en-KE"
	{status}
	onPay={pay}
	onRetry={() => (status = "idle")}
	onContinue={() => window.location.assign("/dashboard")}
/>
