import {
	Checkout,
	type CheckoutPayment,
	type CheckoutStatus,
} from "@senly/react";
import { useState } from "react";

export function CheckoutPage() {
	const [status, setStatus] = useState<CheckoutStatus>("idle");

	async function pay(payment: CheckoutPayment) {
		setStatus("processing");
		const res = await fetch("/api/checkout/pay", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payment),
		});
		setStatus(res.ok ? "succeeded" : "failed");
	}

	return (
		<Checkout
			merchant={{ name: "Acme" }}
			product={{ name: "Acme Pro" }}
			mode="subscription"
			price={2500}
			priceNote="per month"
			total={2500}
			format={{ style: "currency", currency: "KES", maximumFractionDigits: 0 }}
			locales="en-KE"
			status={status}
			onPay={pay}
			onRetry={() => setStatus("idle")}
			onContinue={() => window.location.assign("/dashboard")}
		/>
	);
}
