"use client";

import { cn } from "@senly/ui";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
import { Badge } from "@senly/ui/badge";
import { Button, buttonVariants } from "@senly/ui/button";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useId, useState } from "react";

type CustomerPortalSubscriptionStatus =
	| "active"
	| "trialing"
	| "past_due"
	| "canceled";

type CustomerPortalInvoiceStatus = "paid" | "open" | "overdue" | "void";

type CustomerPortalCustomer = {
	name: string;
	email: string;
};

type CustomerPortalSubscription = {
	planName: string;
	status: CustomerPortalSubscriptionStatus;
	amount: ReactNode;
	interval: "month" | "year";
	renewsOn?: string;
	trialEndsOn?: string;
	cancelAtPeriodEnd?: boolean;
};

type CustomerPortalPaymentMethod = {
	label: string;
	detail?: string;
};

type CustomerPortalInvoice = {
	id: string;
	number: string;
	date: string;
	amount: ReactNode;
	status: CustomerPortalInvoiceStatus;
};

type CustomerPortalLabels = {
	currentPlan: string;
	paymentMethod: string;
	billingHistory: string;
	account: string;
	changePlan: string;
	choosePlan: string;
	cancelPlan: string;
	resumePlan: string;
	updatePaymentMethod: string;
	addPaymentMethod: string;
	noPlan: string;
	noPlanDescription: string;
	noPaymentMethod: string;
	noInvoices: string;
	viewInvoice: string;
	cancelTitle: string;
	cancelDescription: string;
	cancelConfirm: string;
	cancelDismiss: string;
	name: string;
	email: string;
};

const defaultLabels: CustomerPortalLabels = {
	currentPlan: "Current plan",
	paymentMethod: "Payment method",
	billingHistory: "Billing history",
	account: "Account",
	changePlan: "Change plan",
	choosePlan: "Choose a plan",
	cancelPlan: "Cancel plan",
	resumePlan: "Resume plan",
	updatePaymentMethod: "Update",
	addPaymentMethod: "Add",
	noPlan: "No active plan",
	noPlanDescription: "Pick a plan to get started.",
	noPaymentMethod: "No payment method on file",
	noInvoices: "No invoices yet",
	viewInvoice: "View",
	cancelTitle: "Cancel your plan?",
	cancelDescription:
		"You keep access until the end of the current billing period. You can resume any time before then.",
	cancelConfirm: "Cancel plan",
	cancelDismiss: "Keep plan",
	name: "Name",
	email: "Email",
};

const subscriptionStatusLabel: Record<
	CustomerPortalSubscriptionStatus,
	string
> = {
	active: "Active",
	trialing: "Trial",
	past_due: "Past due",
	canceled: "Canceled",
};

const subscriptionStatusTone: Record<CustomerPortalSubscriptionStatus, Tone> = {
	active: "success",
	trialing: "neutral",
	past_due: "danger",
	canceled: "muted",
};

const invoiceStatusLabel: Record<CustomerPortalInvoiceStatus, string> = {
	paid: "Paid",
	open: "Open",
	overdue: "Overdue",
	void: "Void",
};

const invoiceStatusTone: Record<CustomerPortalInvoiceStatus, Tone> = {
	paid: "success",
	open: "neutral",
	overdue: "danger",
	void: "muted",
};

type Tone = "success" | "warning" | "danger" | "neutral" | "muted";

type CustomerPortalProps = Omit<ComponentPropsWithoutRef<"div">, "title"> & {
	customer: CustomerPortalCustomer;
	subscription?: CustomerPortalSubscription;
	paymentMethod?: CustomerPortalPaymentMethod;
	invoices?: CustomerPortalInvoice[];
	title?: ReactNode;
	description?: ReactNode;
	labels?: Partial<CustomerPortalLabels>;
	onChangePlan?: () => void;
	onCancelSubscription?: () => void;
	onResumeSubscription?: () => void;
	onUpdatePaymentMethod?: () => void;
	onViewInvoice?: (id: string) => void;
};

function StatusBadge({ tone, children }: { tone: Tone; children: ReactNode }) {
	return (
		<Badge
			variant="outline"
			className={cn(
				"senly-customer-portal__status",
				`senly-customer-portal__status--${tone}`,
			)}
		>
			{children}
		</Badge>
	);
}

function periodLine(subscription: CustomerPortalSubscription): string | null {
	if (subscription.status === "canceled") return null;
	if (subscription.cancelAtPeriodEnd) {
		return subscription.renewsOn
			? `Cancels on ${subscription.renewsOn}`
			: "Cancels at the end of the billing period";
	}
	if (subscription.status === "trialing" && subscription.trialEndsOn) {
		return `Trial ends on ${subscription.trialEndsOn}`;
	}
	if (subscription.renewsOn) return `Renews on ${subscription.renewsOn}`;
	return null;
}

function PhoneIcon() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.25"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<rect x="4.5" y="1.5" width="7" height="13" rx="1.5" />
			<path d="M7 12.25h2" />
		</svg>
	);
}

function CustomerPortal({
	customer,
	subscription,
	paymentMethod,
	invoices = [],
	title = "Billing",
	description = "Manage your plan, payment method and invoices.",
	labels: labelOverrides,
	onChangePlan,
	onCancelSubscription,
	onResumeSubscription,
	onUpdatePaymentMethod,
	onViewInvoice,
	className,
	...props
}: CustomerPortalProps) {
	const labels = { ...defaultLabels, ...labelOverrides };
	const id = useId();
	const [confirmOpen, setConfirmOpen] = useState(false);

	const method = paymentMethod
		? { ...paymentMethod, label: paymentMethod.label || "Mobile money" }
		: undefined;
	const period = subscription ? periodLine(subscription) : null;
	const canCancel =
		subscription !== undefined &&
		!subscription.cancelAtPeriodEnd &&
		subscription.status !== "canceled";
	const canResume = subscription?.cancelAtPeriodEnd === true;

	return (
		<div
			data-slot="customer-portal"
			className={cn("senly-customer-portal", className)}
			{...props}
		>
			<header className="senly-customer-portal__header">
				<h2 className="senly-customer-portal__title">{title}</h2>
				{description ? (
					<p className="senly-customer-portal__description">{description}</p>
				) : null}
			</header>

			<section
				className="senly-customer-portal__section"
				aria-labelledby={`${id}-plan`}
			>
				<h3 id={`${id}-plan`} className="senly-customer-portal__heading">
					{labels.currentPlan}
				</h3>
				{subscription ? (
					<div className="senly-customer-portal__plan">
						<div className="senly-customer-portal__plan-main">
							<div className="senly-customer-portal__plan-name-row">
								<span className="senly-customer-portal__plan-name">
									{subscription.planName}
								</span>
								<StatusBadge tone={subscriptionStatusTone[subscription.status]}>
									{subscriptionStatusLabel[subscription.status]}
								</StatusBadge>
							</div>
							<p className="senly-customer-portal__price">
								<span className="senly-customer-portal__amount">
									{subscription.amount}
								</span>
								<span className="senly-customer-portal__interval">
									{" "}
									/ {subscription.interval}
								</span>
							</p>
							{period ? (
								<p className="senly-customer-portal__meta">{period}</p>
							) : null}
						</div>
						<div className="senly-customer-portal__actions">
							{canResume ? (
								<Button size="sm" onClick={onResumeSubscription}>
									{labels.resumePlan}
								</Button>
							) : null}
							<Button
								size="sm"
								variant={canResume ? "outline" : "default"}
								onClick={onChangePlan}
							>
								{labels.changePlan}
							</Button>
							{canCancel ? (
								<Button
									size="sm"
									variant="ghost"
									onClick={() => setConfirmOpen(true)}
								>
									{labels.cancelPlan}
								</Button>
							) : null}
						</div>
					</div>
				) : (
					<div className="senly-customer-portal__empty">
						<div>
							<p className="senly-customer-portal__empty-title">
								{labels.noPlan}
							</p>
							<p className="senly-customer-portal__meta">
								{labels.noPlanDescription}
							</p>
						</div>
						<Button size="sm" onClick={onChangePlan}>
							{labels.choosePlan}
						</Button>
					</div>
				)}
			</section>

			<section
				className="senly-customer-portal__section"
				aria-labelledby={`${id}-method`}
			>
				<h3 id={`${id}-method`} className="senly-customer-portal__heading">
					{labels.paymentMethod}
				</h3>
				<div className="senly-customer-portal__row">
					<span className="senly-customer-portal__method-icon">
						<PhoneIcon />
					</span>
					<div className="senly-customer-portal__row-text">
						{method ? (
							<>
								<span className="senly-customer-portal__row-label">
									{method.label}
								</span>
								{method.detail ? (
									<span className="senly-customer-portal__meta">
										{method.detail}
									</span>
								) : null}
							</>
						) : (
							<span className="senly-customer-portal__meta">
								{labels.noPaymentMethod}
							</span>
						)}
					</div>
					<Button size="sm" variant="outline" onClick={onUpdatePaymentMethod}>
						{method ? labels.updatePaymentMethod : labels.addPaymentMethod}
					</Button>
				</div>
			</section>

			<section
				className="senly-customer-portal__section"
				aria-labelledby={`${id}-history`}
			>
				<h3 id={`${id}-history`} className="senly-customer-portal__heading">
					{labels.billingHistory}
				</h3>
				{invoices.length > 0 ? (
					<table
						className="senly-customer-portal__invoices"
						aria-labelledby={`${id}-history`}
					>
						<thead className="senly-customer-portal__sr-only">
							<tr>
								<th scope="col">Invoice</th>
								<th scope="col">Date</th>
								<th scope="col">Amount</th>
								<th scope="col">Status</th>
								<th scope="col">Actions</th>
							</tr>
						</thead>
						<tbody>
							{invoices.map((invoice) => (
								<tr key={invoice.id} className="senly-customer-portal__invoice">
									<td className="senly-customer-portal__invoice-number">
										{invoice.number}
									</td>
									<td className="senly-customer-portal__invoice-date">
										{invoice.date}
									</td>
									<td className="senly-customer-portal__invoice-amount">
										{invoice.amount}
									</td>
									<td className="senly-customer-portal__invoice-status">
										<StatusBadge tone={invoiceStatusTone[invoice.status]}>
											{invoiceStatusLabel[invoice.status]}
										</StatusBadge>
									</td>
									<td className="senly-customer-portal__invoice-action">
										<Button
											size="xs"
											variant="ghost"
											aria-label={`${labels.viewInvoice} invoice ${invoice.number}`}
											onClick={() => onViewInvoice?.(invoice.id)}
										>
											{labels.viewInvoice}
										</Button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				) : (
					<p className="senly-customer-portal__empty-line">
						{labels.noInvoices}
					</p>
				)}
			</section>

			<section
				className="senly-customer-portal__section"
				aria-labelledby={`${id}-account`}
			>
				<h3 id={`${id}-account`} className="senly-customer-portal__heading">
					{labels.account}
				</h3>
				<dl className="senly-customer-portal__details">
					<div className="senly-customer-portal__detail">
						<dt>{labels.name}</dt>
						<dd>{customer.name}</dd>
					</div>
					<div className="senly-customer-portal__detail">
						<dt>{labels.email}</dt>
						<dd>{customer.email}</dd>
					</div>
				</dl>
			</section>

			<AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{labels.cancelTitle}</AlertDialogTitle>
						<AlertDialogDescription>
							{labels.cancelDescription}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogClose
							className={buttonVariants({ variant: "outline" })}
						>
							{labels.cancelDismiss}
						</AlertDialogClose>
						<Button
							variant="destructive"
							onClick={() => {
								setConfirmOpen(false);
								onCancelSubscription?.();
							}}
						>
							{labels.cancelConfirm}
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

export type {
	CustomerPortalCustomer,
	CustomerPortalInvoice,
	CustomerPortalInvoiceStatus,
	CustomerPortalLabels,
	CustomerPortalPaymentMethod,
	CustomerPortalProps,
	CustomerPortalSubscription,
	CustomerPortalSubscriptionStatus,
};
export { CustomerPortal };
