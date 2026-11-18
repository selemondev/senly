import { CustomerPortal } from "@senly/react";
import { useCallback, useEffect, useState } from "react";

type List<T> = { data: T[] };
type Summary = { customer: { name: string | null; email: string | null } };
type Invoice = {
	id: string;
	number: string | null;
	status: string;
	amount_due: number;
	total: number;
	due_date: number | null;
	created_at: number;
};
type Subscription = {
	id: string;
	status: string;
	cancel_at_period_end: boolean;
	current_period_end: number;
	items: {
		product_name: string | null;
		unit_amount: number | null;
		billing_interval: string | null;
	}[];
};
type PaymentMethod = { id: string; phone_number: string; is_default: boolean };

const day = (unix: number) =>
	new Date(unix * 1000).toLocaleDateString("en-KE", {
		month: "short",
		day: "numeric",
	});

const invoiceStatus = (status: string) =>
	status === "PAID"
		? ("paid" as const)
		: status === "OPEN" || status === "UNCOLLECTIBLE"
			? ("open" as const)
			: ("void" as const);

const subscriptionStatus = (status: string) =>
	status === "TRIALING"
		? ("trialing" as const)
		: status === "PAST_DUE"
			? ("past_due" as const)
			: status === "CANCELED"
				? ("canceled" as const)
				: ("active" as const);

export function BillingPage({ token }: { token: string }) {
	const base = `/api/billing/customer_portal/${token}`;
	const [summary, setSummary] = useState<Summary>();
	const [invoices, setInvoices] = useState<Invoice[]>([]);
	const [subscription, setSubscription] = useState<Subscription>();
	const [methods, setMethods] = useState<PaymentMethod[]>([]);

	const call = useCallback(
		async <T,>(path: string, body?: Record<string, unknown>): Promise<T> => {
			const response = await fetch(`${base}${path}`, {
				method: body ? "POST" : "GET",
				headers: { "content-type": "application/json" },
				body: body ? JSON.stringify(body) : undefined,
			});
			return response.json();
		},
		[base],
	);

	const load = useCallback(async () => {
		setSummary(await call<Summary>(""));
		setInvoices((await call<List<Invoice>>("/invoices")).data);
		setSubscription((await call<List<Subscription>>("/subscriptions")).data[0]);
		setMethods((await call<List<PaymentMethod>>("/payment_methods")).data);
	}, [call]);

	useEffect(() => {
		void load();
	}, [load]);

	if (!summary) return null;

	const item = subscription?.items[0];
	const subscriptionAction = (action: "cancel" | "resume") => async () => {
		if (!subscription) return;
		await call(`/subscriptions/${subscription.id}/${action}`, {});
		await load();
	};

	return (
		<CustomerPortal
			customer={{
				name: summary.customer.name ?? "",
				email: summary.customer.email ?? "",
			}}
			subscription={
				subscription && {
					planName: item?.product_name ?? "Plan",
					status: subscriptionStatus(subscription.status),
					amount: (item?.unit_amount ?? 0) / 100,
					interval: item?.billing_interval === "YEAR" ? "year" : "month",
					renewsOn: day(subscription.current_period_end),
					cancelAtPeriodEnd: subscription.cancel_at_period_end,
				}
			}
			invoices={invoices.map((invoice) => ({
				id: invoice.id,
				number: invoice.number ?? invoice.id,
				date: day(invoice.created_at),
				dueDate: invoice.due_date ? day(invoice.due_date) : undefined,
				amount:
					invoiceStatus(invoice.status) === "open"
						? invoice.amount_due / 100
						: invoice.total / 100,
				status: invoiceStatus(invoice.status),
			}))}
			paymentMethods={methods.map((method) => ({
				id: method.id,
				label: "M-PESA",
				detail: method.phone_number,
				isDefault: method.is_default,
			}))}
			format={{ style: "currency", currency: "KES", maximumFractionDigits: 0 }}
			locales="en-KE"
			onPayInvoice={async (id) => {
				await call(`/invoices/${id}/pay`, {});
				await load();
			}}
			onCancelSubscription={subscriptionAction("cancel")}
			onResumeSubscription={subscriptionAction("resume")}
			onMakeDefaultPaymentMethod={async (id) => {
				if (!id) return;
				await call(`/payment_methods/${id}/default`, {});
				await load();
			}}
		/>
	);
}
