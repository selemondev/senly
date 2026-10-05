"use client";

import {
	Checkout,
	CustomerPortal,
	InvoiceDetail,
	PricingTable,
	UsageChart,
	UsageMeters,
	type AnimatedNumberFormat,
	type CheckoutStatus,
	type CustomerPortalSection,
} from "@senly/react";
import { useEffect, useRef, useState } from "react";

import { Section } from "./kit/section";
import { Showcase, type ShowcaseView } from "./kit/showcase";
import { usePrefersReducedMotion } from "./kit/use-playback";

const ignore = () => {};

const KES_FORMAT: AnimatedNumberFormat = {
	style: "currency",
	currency: "KES",
	currencyDisplay: "code",
	maximumFractionDigits: 0,
};

type CheckoutBeat = {
	ms: number;
	open: boolean;
	code: string;
	applying: boolean;
	discounted: boolean;
	status: CheckoutStatus;
	error?: string;
};

const DISCOUNT_CODE = "LAUNCH20";
// Keystroke gaps with a little jitter so the typing reads as a person's.
const KEYSTROKE_MS = [52, 47, 58, 45, 56, 49, 60, 51];

const IDLE_BEAT: CheckoutBeat = {
	ms: 1200,
	open: false,
	code: "",
	applying: false,
	discounted: false,
	status: "idle",
};

/** Opens the code field, types LAUNCH20, applies it, removes it, then pays; loops while the Checkout row is open. */
const CHECKOUT_BEATS: readonly CheckoutBeat[] = [
	IDLE_BEAT,
	{ ...IDLE_BEAT, ms: 700, open: true },
	...KEYSTROKE_MS.map((ms, index) => ({
		...IDLE_BEAT,
		ms,
		open: true,
		code: DISCOUNT_CODE.slice(0, index + 1),
	})),
	{ ...IDLE_BEAT, ms: 500, open: true, code: DISCOUNT_CODE },
	{ ...IDLE_BEAT, ms: 900, open: true, code: DISCOUNT_CODE, applying: true },
	{ ...IDLE_BEAT, ms: 2000, discounted: true },
	{ ...IDLE_BEAT, ms: 1400 },
	{ ...IDLE_BEAT, ms: 2600, status: "processing" },
	{ ...IDLE_BEAT, ms: 3600, status: "succeeded" },
];

/** One full loop, so the Components stage waits for the payment to land before moving on. */
const CHECKOUT_LOOP_MS = CHECKOUT_BEATS.reduce((sum, beat) => sum + beat.ms, 0);

/** Reduced motion skips the loop and shows the code already applied. */
const SETTLED_BEAT: CheckoutBeat = { ...IDLE_BEAT, discounted: true };

/** Product art for the demo's line items: neutral surfaces from the theme, so it sits calmly in light and dark. */
function AcmeProArt() {
	return (
		<svg
			viewBox="0 0 40 40"
			aria-hidden="true"
			style={{ color: "var(--senly-color-muted-foreground)" }}
		>
			<rect width="40" height="40" fill="var(--senly-color-muted)" />
			<rect
				x="8.5"
				y="10.5"
				width="23"
				height="19"
				rx="3"
				fill="var(--senly-color-card)"
				stroke="currentColor"
				strokeOpacity="0.2"
			/>
			<path d="M8.5 15.5h23" stroke="currentColor" strokeOpacity="0.14" />
			<circle cx="11.5" cy="13" r="0.75" fill="currentColor" opacity="0.4" />
			<circle cx="14" cy="13" r="0.75" fill="currentColor" opacity="0.4" />
			<rect
				x="12"
				y="23"
				width="2.5"
				height="3.5"
				rx="0.75"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="16"
				y="21"
				width="2.5"
				height="5.5"
				rx="0.75"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="20"
				y="19.5"
				width="2.5"
				height="7"
				rx="0.75"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="24"
				y="18"
				width="2.5"
				height="8.5"
				rx="0.75"
				fill="var(--senly-color-brand)"
			/>
		</svg>
	);
}

function ExtraSeatArt() {
	return (
		<svg
			viewBox="0 0 40 40"
			aria-hidden="true"
			style={{ color: "var(--senly-color-muted-foreground)" }}
		>
			<rect width="40" height="40" fill="var(--senly-color-muted)" />
			<rect
				x="12.5"
				y="8.5"
				width="20"
				height="14"
				rx="2.5"
				fill="var(--senly-color-card)"
				stroke="currentColor"
				strokeOpacity="0.14"
			/>
			<rect
				x="7.5"
				y="14.5"
				width="22"
				height="16"
				rx="2.5"
				fill="var(--senly-color-card)"
				stroke="currentColor"
				strokeOpacity="0.22"
			/>
			<rect
				x="10.5"
				y="19"
				width="5"
				height="4"
				rx="1"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="18"
				y="19.5"
				width="8"
				height="1.5"
				rx="0.75"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="18"
				y="22.5"
				width="5.5"
				height="1.5"
				rx="0.75"
				fill="currentColor"
				opacity="0.2"
			/>
			<circle cx="26" cy="27" r="1.25" fill="var(--senly-color-brand)" />
		</svg>
	);
}

const REJECTED = "This code isn't valid";

function CheckoutDemo({ open, playing }: { open: boolean; playing: boolean }) {
	const reduced = usePrefersReducedMotion();
	const [step, setStep] = useState(0);
	const [touched, setTouched] = useState(false);
	const [manual, setManual] = useState<CheckoutBeat>(IDLE_BEAT);
	const cycling = open && playing && !reduced && !touched;
	// Time left on the current beat, so a pause (stage off screen or hovered) holds the beat instead of restarting it.
	const remaining = useRef(CHECKOUT_BEATS[0]!.ms);

	const timers = useRef<number[]>([]);

	useEffect(() => {
		setStep(0);
		remaining.current = CHECKOUT_BEATS[0]!.ms;
		setTouched(false);
		setManual(IDLE_BEAT);
		for (const timer of timers.current) window.clearTimeout(timer);
		timers.current = [];
	}, [open]);

	useEffect(() => {
		if (!cycling) return;
		const started = performance.now();
		const left = remaining.current;
		let fired = false;
		const timer = window.setTimeout(() => {
			fired = true;
			const next = (step + 1) % CHECKOUT_BEATS.length;
			remaining.current = CHECKOUT_BEATS[next]!.ms;
			setStep(next);
		}, left);
		return () => {
			window.clearTimeout(timer);
			// Only a pause banks the time spent; a fired timer has already set the next beat's time.
			if (!fired)
				remaining.current = Math.max(0, left - (performance.now() - started));
		};
	}, [cycling, step]);

	const scripted = open && !reduced && !touched;
	const current = touched
		? manual
		: scripted
			? CHECKOUT_BEATS[step]!
			: reduced
				? SETTLED_BEAT
				: IDLE_BEAT;
	const total = current.discounted ? 2800 : 3500;
	useEffect(
		() => () => {
			for (const timer of timers.current) window.clearTimeout(timer);
		},
		[],
	);
	const later = (ms: number, run: () => void) => {
		timers.current.push(window.setTimeout(run, ms));
	};
	const update = (patch: Partial<CheckoutBeat>) =>
		setManual((value) => ({ ...value, ...patch }));

	// The first touch stops the script and hands the visitor the beat on screen.
	const take = () => {
		if (touched) return;
		setTouched(true);
		setManual({
			...current,
			applying: false,
			status: current.status === "processing" ? "idle" : current.status,
		});
	};

	return (
		<div onPointerDownCapture={take} onKeyDownCapture={take}>
			<Checkout
				merchant={{ name: "Acme" }}
				product={{ name: "Acme Pro" }}
				mode="subscription"
				price={2500}
				priceNote="per month"
				items={[
					{
						name: "Acme Pro",
						description: "Billed monthly",
						image: <AcmeProArt />,
						amount: 2500,
					},
					{
						name: "Extra seat",
						description: "Billed monthly",
						quantity: 2,
						image: <ExtraSeatArt />,
						amount: 1000,
					},
				]}
				summary={[
					{ label: "Subtotal", value: 3500 },
					{ label: "Taxes", value: 0 },
					{ label: "Total due today", value: total, emphasis: true },
				]}
				discount={
					current.discounted
						? { code: DISCOUNT_CODE, label: "20% off", amount: -700 }
						: undefined
				}
				discountOpen={current.open}
				onDiscountOpenChange={(next) => update({ open: next })}
				discountCode={current.code}
				onDiscountCodeChange={(code) => update({ code, error: undefined })}
				discountStatus={current.applying ? "applying" : "idle"}
				discountError={current.error}
				onApplyDiscount={(code) => {
					update({ applying: true, error: undefined });
					later(800, () =>
						update(
							code.trim().toUpperCase() === DISCOUNT_CODE
								? { applying: false, discounted: true }
								: { applying: false, error: REJECTED },
						),
					);
				}}
				onRemoveDiscount={() => update({ discounted: false })}
				total={total}
				format={KES_FORMAT}
				locales="en-KE"
				status={current.status}
				defaultEmail="ada@acme.dev"
				defaultFirstName="Amani"
				defaultLastName="Otieno"
				defaultPhoneNumber="0712 345 678"
				allowBusiness
				onPay={() => {
					update({ status: "processing" });
					later(2600, () => update({ status: "succeeded" }));
				}}
				reference="ACME-7F3K2Q"
				onContinue={() => update({ status: "idle" })}
			/>
		</div>
	);
}

const PLANS = [
	{
		id: "starter",
		name: "Starter",
		description: "For your first customers.",
		price: { monthly: 1000, yearly: 10000 },
		features: [
			"Hosted checkout",
			"Invoices and receipts",
			"Mobile money payments",
			"Up to 100 customers",
			"Email support",
		],
	},
	{
		id: "pro",
		name: "Pro",
		description: "For teams billing every month.",
		price: { monthly: 2500, yearly: 25000 },
		features: [
			"Everything in Starter",
			"Usage-based pricing",
			"Customer portal",
			"Up to 1,000 customers",
			"Discount codes",
		],
		badge: "Most popular",
		highlighted: true,
	},
	{
		id: "scale",
		name: "Scale",
		description: "For high volume teams.",
		price: { monthly: 7500, yearly: 75000 },
		features: [
			"Everything in Pro",
			"Agent payments",
			"Unlimited customers",
			"Custom invoice branding",
			"Priority support",
		],
	},
];

const INVOICES = [
	{
		id: "inv_47",
		number: "ACME-0047",
		date: "Oct 1",
		dueDate: "Oct 15",
		amount: "KES 1,000",
		status: "open" as const,
	},
	{
		id: "inv_46",
		number: "ACME-0046",
		date: "Sep 1",
		dueDate: "Sep 15",
		amount: "KES 1,500",
		status: "overdue" as const,
	},
	{
		id: "inv_45",
		number: "ACME-0045",
		date: "Aug 1",
		dueDate: "Aug 15",
		amount: "KES 1,000",
		status: "paid" as const,
	},
	{
		id: "inv_44",
		number: "ACME-0044",
		date: "Jul 14",
		dueDate: "Jul 28",
		amount: "KES 500",
		status: "void" as const,
	},
	{
		id: "inv_43",
		number: "ACME-0043",
		date: "Jul 1",
		dueDate: "Jul 15",
		amount: "KES 1,000",
		status: "paid" as const,
	},
	{
		id: "inv_42",
		number: "ACME-0042",
		date: "Jun 1",
		dueDate: "Jun 15",
		amount: "KES 1,000",
		status: "paid" as const,
	},
];

const CORE_FEATURES = [
	"Hosted checkout",
	"Invoices and receipts",
	"Mobile money payments",
	"Email support",
];
const GROWTH_FEATURES = [
	"Usage-based pricing",
	"Customer portal",
	"Discount codes",
];

/** Full feature lists so the portal's plan comparison has one row per feature. */
const PORTAL_FEATURES: Record<string, string[]> = {
	starter: CORE_FEATURES,
	pro: [...CORE_FEATURES, ...GROWTH_FEATURES],
	scale: [
		...CORE_FEATURES,
		...GROWTH_FEATURES,
		"Agent payments",
		"Custom invoice branding",
		"Priority support",
	],
};

const PORTAL_PLANS = PLANS.map((plan) => ({
	...plan,
	features: PORTAL_FEATURES[plan.id] ?? plan.features,
}));

const METERS = [
	{ id: "calls", name: "API calls", used: 48210, limit: 100000, unit: "calls" },
	{ id: "seats", name: "Seats", used: 8, limit: 10, unit: "seats" },
	{ id: "storage", name: "Storage", used: 32, limit: 50, unit: "GB" },
];

type PortalStep = { section: CustomerPortalSection; plan: string | null };

/** Overview, then Plans, then the Pro checkout drawer, then back, looping while the row is open. */
const PORTAL_STEPS: readonly (PortalStep & { ms: number })[] = [
	{ section: "overview", plan: null, ms: 1600 },
	{ section: "plans", plan: null, ms: 1400 },
	{ section: "plans", plan: "pro", ms: 2400 },
	{ section: "plans", plan: null, ms: 800 },
];

function PortalDemo({ open }: { open: boolean }) {
	const reduced = usePrefersReducedMotion();
	const [step, setStep] = useState(0);
	const [touched, setTouched] = useState(false);
	const [manual, setManual] = useState<PortalStep>(PORTAL_STEPS[0]!);
	const cycling = open && !reduced && !touched;

	useEffect(() => {
		setStep(0);
		setTouched(false);
		setManual(PORTAL_STEPS[0]!);
	}, [open]);

	useEffect(() => {
		if (!cycling) return;
		const timer = window.setTimeout(
			() => setStep((value) => (value + 1) % PORTAL_STEPS.length),
			PORTAL_STEPS[step]!.ms,
		);
		return () => window.clearTimeout(timer);
	}, [cycling, step]);

	const shown = cycling ? PORTAL_STEPS[step]! : manual;
	const take = (next: Partial<PortalStep>) => {
		setTouched(true);
		setManual({ ...shown, ...next });
	};

	return (
		<CustomerPortal
			onPointerDown={() => setTouched(true)}
			customer={{ name: "Ada Lovelace", email: "ada@acme.dev" }}
			subscription={{
				planName: "Starter",
				status: "active",
				amount: 1000,
				interval: "month",
				renewsOn: "Nov 1, 2026",
			}}
			upcomingInvoice={{
				date: "Nov 1, 2026",
				amount: 1500,
				lines: [
					{ label: "Starter plan", amount: 1000 },
					{ label: "Extra seats (2)", amount: 500 },
				],
			}}
			paymentMethods={[
				{
					id: "pm_1",
					label: "Mobile money",
					detail: "0712 ••• 678",
					isDefault: true,
				},
				{ id: "pm_2", label: "Mobile money", detail: "0733 ••• 214" },
			]}
			billingDetails={{
				name: "Acme Ltd",
				email: "billing@acme.dev",
				phone: "0712 345 678",
				address: "4 Riverside Drive",
			}}
			plans={PORTAL_PLANS}
			plansNote="Changes apply right away. Unused time is credited to your next invoice."
			usage={METERS}
			usagePeriod="Oct 1 to Oct 31"
			usageHistory={{
				data: USAGE,
				series: [{ key: "calls", label: "API calls" }],
			}}
			usageCharges={480}
			invoices={INVOICES}
			invoiceSummary={{ paidThisYear: 12500, outstanding: 2500 }}
			format={KES_FORMAT}
			locales="en-KE"
			section={shown.section}
			onSectionChange={(section) => take({ section })}
			checkoutPlanId={shown.plan}
			onCheckoutPlanIdChange={(plan) => take({ plan })}
			onSubscribe={ignore}
			onCancelSubscription={ignore}
			onUpdatePaymentMethod={ignore}
			onMakeDefaultPaymentMethod={ignore}
			onRemovePaymentMethod={ignore}
			onEditBillingDetails={ignore}
			onViewInvoice={ignore}
			onPayInvoice={ignore}
		/>
	);
}

const USAGE = [
	{ date: "Sep 28", calls: 4100 },
	{ date: "Sep 29", calls: 5200 },
	{ date: "Sep 30", calls: 4800 },
	{ date: "Oct 1", calls: 6900 },
	{ date: "Oct 2", calls: 7400 },
	{ date: "Oct 3", calls: 8800 },
	{ date: "Oct 4", calls: 11000 },
];

const VIEWS: readonly ShowcaseView[] = [
	{
		id: "checkout",
		label: "Checkout",
		description:
			"A two-pane checkout: an order summary beside a form that takes an email and phone number, waits for approval and confirms the payment.",
		items: ["<Checkout />"],
		cardClassName: "w-[min(50rem,100%)]",
		ms: CHECKOUT_LOOP_MS,
		render: (open, playing) => <CheckoutDemo open={open} playing={playing} />,
	},
	{
		id: "pricing",
		label: "Pricing table",
		description:
			"Your plans side by side, with a monthly or yearly switch and one button to start.",
		items: ["<PricingTable />"],
		cardClassName: "w-full lg:w-[min(50rem,96%)]",
		render: () => (
			<PricingTable
				plans={PLANS}
				format={KES_FORMAT}
				locales="en-KE"
				defaultInterval="yearly"
				currentPlanId="starter"
				yearlyBadge="2 months free"
				onSelect={ignore}
			/>
		),
	},
	{
		id: "portal",
		label: "Customer portal",
		description:
			"Customers change their plan, update how they pay and find past invoices on their own.",
		items: ["<CustomerPortal />"],
		cardClassName: "w-[min(56.25rem,100%)] lg:w-[88%]",
		render: (open) => <PortalDemo open={open} />,
	},
	{
		id: "invoices",
		label: "Invoices",
		description:
			"Clear invoices your customers can read, pay and download, plus a list of every one.",
		items: ["<InvoiceDetail />", "<InvoiceList />"],
		cardClassName: "w-[min(36rem,100%)]",
		render: () => (
			<InvoiceDetail
				merchant={{ name: "Acme" }}
				invoice={{
					number: "ACME-0042",
					status: "open",
					issuedOn: "Oct 1, 2026",
					dueOn: "Oct 15, 2026",
					billedTo: { name: "Ada Lovelace", email: "ada@acme.dev" },
					lines: [
						{ label: "Pro plan", quantity: 1, amount: "KES 2,500" },
						{ label: "Extra seats", quantity: 2, amount: "KES 1,000" },
					],
					total: "KES 3,500",
					amountDue: "KES 3,500",
				}}
				onPay={ignore}
				onDownload={ignore}
			/>
		),
	},
	{
		id: "usage",
		label: "Usage",
		description:
			"Meters and charts that show customers what they used and what is left this period.",
		items: ["<UsageMeters />", "<UsageChart />"],
		cardClassName: "w-[min(36rem,100%)] lg:w-[min(48rem,96%)]",
		render: () => (
			<div className="grid items-start gap-3 lg:grid-cols-2">
				<UsageMeters period="Resets Nov 1" meters={METERS} />
				<UsageChart
					title="API calls"
					data={USAGE}
					series={[{ key: "calls", label: "API calls" }]}
					total="48,210"
				/>
			</div>
		),
	},
];

export function ComponentsShowcase() {
	return (
		<Section
			id="components"
			wide
			label="Components"
			title="Billing screens, ready to drop in"
			lede="Drop-in React components for checkout, pricing, the customer portal, invoices and usage. They pick up your brand and work in light and dark."
			action={{ label: "Read the quickstart", href: "/docs" }}
			compose={(header) => (
				<Showcase
					header={header}
					views={VIEWS}
					stageClassName="px-1 py-6 lg:min-h-[40rem] lg:py-20 lg:[mask-composite:intersect] lg:[mask-image:linear-gradient(to_right,transparent,#000_6%,#000_94%,transparent),linear-gradient(to_bottom,transparent,#000_4rem,#000_calc(100%_-_4rem),transparent)]"
					neighbourClassName="max-lg:hidden"
					columnsClassName="lg:grid-cols-[minmax(0,28fr)_minmax(0,72fr)]"
				/>
			)}
		/>
	);
}
