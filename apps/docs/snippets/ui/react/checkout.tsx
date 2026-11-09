import {
	Checkout,
	type CheckoutPayment,
	type CheckoutStatus,
} from "@senly/react";
import { useEffect, useRef, useState } from "react";

type PublicSession = {
	status: "OPEN" | "COMPLETE" | "EXPIRED";
	payment: { status: string } | null;
};

function wait(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", stop);
			resolve();
		}, ms);
		function stop() {
			clearTimeout(timer);
			reject(signal?.reason);
		}
		if (signal?.aborted) stop();
		else signal?.addEventListener("abort", stop, { once: true });
	});
}

async function settled(
	session: string,
	signal?: AbortSignal,
): Promise<CheckoutStatus> {
	while (true) {
		await wait(2000, signal);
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

export function CheckoutPage({ token }: { token: string }) {
	const session = `/api/billing/checkout/sessions/public/${token}`;
	const [status, setStatus] = useState<CheckoutStatus>("idle");
	const signal = useRef<AbortSignal>(undefined);

	useEffect(() => {
		const controller = new AbortController();
		signal.current = controller.signal;
		return () => controller.abort();
	}, []);

	async function pay(payment: CheckoutPayment) {
		setStatus("processing");
		try {
			const res = await fetch(`${session}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ phone_number: payment.phoneNumber }),
				signal: signal.current,
			});
			setStatus(res.ok ? await settled(session, signal.current) : "failed");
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
