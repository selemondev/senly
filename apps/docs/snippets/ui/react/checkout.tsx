import {
	Checkout,
	type CheckoutPayment,
	type CheckoutStatus,
} from "@senly/react";
import { useState } from "react";

type PublicSession = {
	status: "OPEN" | "COMPLETE" | "EXPIRED";
	payment: { status: string } | null;
};

async function settled(session: string): Promise<CheckoutStatus> {
	for (;;) {
		await new Promise((wait) => setTimeout(wait, 2000));
		const { status: state, payment }: PublicSession = await (
			await fetch(session)
		).json();
		if (state === "COMPLETE") return "succeeded";
		if (
			state === "EXPIRED" ||
			payment?.status === "FAILED" ||
			payment?.status === "CANCELED"
		)
			return "failed";
	}
}

export function CheckoutPage({ token }: { token: string }) {
	const session = `/api/billing/checkout/sessions/public/${token}`;
	const [status, setStatus] = useState<CheckoutStatus>("idle");

	async function pay(payment: CheckoutPayment) {
		setStatus("processing");
		try {
			const res = await fetch(`${session}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ phone_number: payment.phoneNumber }),
			});
			setStatus(res.ok ? await settled(session) : "failed");
		} catch {
			setStatus("failed");
		}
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
