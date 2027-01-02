import { describe, expect, it } from "vitest";

import {
	canCancelPortalSubscription,
	canResumePortalSubscription,
	type CustomerPortalInvoice,
	type CustomerPortalSubscription,
	defaultCustomerPortalLabels as labels,
	filterPortalInvoices,
	isPortalInvoiceOutstanding,
	portalActiveNavItem,
	portalBalanceLines,
	portalBillingRows,
	portalChargeableSavedMethods,
	portalCheckoutPlanLabel,
	portalCountNote,
	portalCurrentPlanId,
	portalInterval,
	portalInvoiceFilters,
	portalMethodLabel,
	portalNav,
	portalNextCharge,
	portalOpenInvoiceCount,
	portalPayInvoiceLabel,
	portalPaymentMethods,
	portalPeriodLine,
	portalPlanFeatures,
	portalPlanPrice,
	portalPrimaryPaymentMethod,
	portalSubscribeLabel,
	portalViewInvoiceLabel,
	revealPortalNavItem,
	parsePortalAlertPercent,
	portalAgentOrderGroups,
	portalActivationsLine,
	portalSeatInitials,
	validatePortalAccount,
	portalStablecoinLines,
	portalMethodGroups,
} from "../src/customer-portal";
import type { PricingPlan } from "../src/pricing-table";

function subscription(
	overrides: Partial<CustomerPortalSubscription> = {},
): CustomerPortalSubscription {
	return {
		planName: "Pro",
		status: "active",
		amount: "KES 2,000",
		interval: "month",
		...overrides,
	};
}

function invoice(
	id: string,
	status: CustomerPortalInvoice["status"],
): CustomerPortalInvoice {
	return { id, number: id, date: "1 Jan", amount: "KES 100", status };
}

const plans: PricingPlan[] = [
	{
		id: "starter",
		name: "Starter",
		price: { monthly: 10 },
		features: ["API", "Email"],
	},
	{
		id: "pro",
		name: "Pro",
		price: { monthly: 20, yearly: 200 },
		features: ["API", "SMS", "Email"],
	},
];

describe("portalNav", () => {
	it("lists only the always-on sections when plans and usage are absent", () => {
		expect(
			portalNav(labels, { plans: false, usage: false }).map((item) => item.id),
		).toEqual(["overview", "invoices", "payment-methods"]);
	});

	it("orders overview, subscriptions, invoices, payment methods, and usage", () => {
		expect(portalNav(labels, { plans: true, usage: true })).toEqual([
			{ id: "overview", label: "Overview" },
			{ id: "plans", label: "Subscriptions" },
			{ id: "invoices", label: "Invoices" },
			{ id: "payment-methods", label: "Payment methods" },
			{ id: "usage", label: "Usage" },
		]);
	});

	it("adds access, agents and account after usage when they have data", () => {
		expect(
			portalNav(labels, {
				plans: false,
				usage: true,
				access: true,
				agents: true,
				account: true,
			}).map((item) => item.id),
		).toEqual([
			"overview",
			"invoices",
			"payment-methods",
			"usage",
			"access",
			"agents",
			"account",
		]);
	});
});

describe("parsePortalAlertPercent", () => {
	it("accepts whole numbers from 1 to 100", () => {
		expect(parsePortalAlertPercent(" 1 ")).toBe(1);
		expect(parsePortalAlertPercent("100")).toBe(100);
	});

	it("rejects zero, over 100, decimals, negatives and text", () => {
		for (const value of ["0", "101", "80.5", "-5", "", "abc", "1e2"]) {
			expect(parsePortalAlertPercent(value)).toBeNull();
		}
	});
});

describe("validatePortalAccount", () => {
	it("requires a first name and allows an empty phone", () => {
		expect(
			validatePortalAccount(
				{ firstName: " ", lastName: "", phone: "" },
				labels,
			),
		).toEqual({ firstName: labels.nameRequired });
	});

	it("rejects a phone with no digits", () => {
		expect(
			validatePortalAccount(
				{ firstName: "Wanjiku", lastName: "Kamau", phone: "abc" },
				labels,
			),
		).toEqual({ phone: labels.phoneInvalid });
	});

	it("accepts a full international phone", () => {
		expect(
			validatePortalAccount(
				{ firstName: "Wanjiku", lastName: "", phone: "+254 712 345 678" },
				labels,
			),
		).toEqual({});
	});
});

describe("portal section helpers", () => {
	it("puts orders that need approval first and keeps the rest in order", () => {
		const order = (id: string, status: "requires_approval" | "completed") => ({
			id,
			agentName: "Bot",
			description: "1 seat",
			amount: "KES 900.00",
			status,
			date: "1 Dec 2026",
		});
		const groups = portalAgentOrderGroups([
			order("a", "completed"),
			order("b", "requires_approval"),
			order("c", "completed"),
		]);
		expect(groups.waiting.map((item) => item.id)).toEqual(["b"]);
		expect(groups.rest.map((item) => item.id)).toEqual(["a", "c"]);
	});

	it("shows the activation limit only when the key has one", () => {
		const key = { id: "k", name: "App", key: "K-••", activations: 2 };
		expect(portalActivationsLine(key, labels)).toBe("2 activated");
		expect(portalActivationsLine({ ...key, activationLimit: 3 }, labels)).toBe(
			"2 of 3 activated",
		);
	});

	it("takes initials from a name or the local part of an email", () => {
		expect(portalSeatInitials("Wanjiku Kamau")).toBe("WK");
		expect(portalSeatInitials("brian.otieno@example.com")).toBe("B");
		expect(portalSeatInitials("Amina")).toBe("A");
	});
});

describe("portalActiveNavItem", () => {
	const nav = portalNav(labels, { plans: false, usage: false });

	it("returns the matching section", () => {
		expect(portalActiveNavItem(nav, "invoices").id).toBe("invoices");
	});

	it("falls back to the first section when the requested one is hidden", () => {
		expect(portalActiveNavItem(nav, "plans").id).toBe("overview");
	});
});

describe("portalPeriodLine", () => {
	it("is empty for canceled plans even with a renewal date", () => {
		expect(
			portalPeriodLine(subscription({ status: "canceled", renewsOn: "1 May" })),
		).toBeNull();
	});

	it("names the cancel date when the plan ends at period end", () => {
		expect(
			portalPeriodLine(
				subscription({ cancelAtPeriodEnd: true, renewsOn: "1 May" }),
			),
		).toBe("Cancels on 1 May");
	});

	it("falls back to generic copy when a cancelling plan has no date", () => {
		expect(portalPeriodLine(subscription({ cancelAtPeriodEnd: true }))).toBe(
			"Cancels at the end of the billing period",
		);
	});

	it("prefers the trial end over the renewal date while trialing", () => {
		expect(
			portalPeriodLine(
				subscription({
					status: "trialing",
					trialEndsOn: "3 Apr",
					renewsOn: "1 May",
				}),
			),
		).toBe("Trial ends on 3 Apr");
	});

	it("uses the renewal date for trials without an end date", () => {
		expect(
			portalPeriodLine(subscription({ status: "trialing", renewsOn: "1 May" })),
		).toBe("Renews on 1 May");
	});

	it("is empty without any dates", () => {
		expect(portalPeriodLine(subscription())).toBeNull();
	});
});

describe("subscription actions", () => {
	it("allows cancelling an active plan only", () => {
		expect(canCancelPortalSubscription(subscription())).toBe(true);
		expect(canCancelPortalSubscription(undefined)).toBe(false);
		expect(
			canCancelPortalSubscription(subscription({ status: "canceled" })),
		).toBe(false);
		expect(
			canCancelPortalSubscription(subscription({ cancelAtPeriodEnd: true })),
		).toBe(false);
	});

	it("allows resuming only a plan set to cancel at period end", () => {
		expect(
			canResumePortalSubscription(subscription({ cancelAtPeriodEnd: true })),
		).toBe(true);
		expect(canResumePortalSubscription(subscription())).toBe(false);
		expect(canResumePortalSubscription(undefined)).toBe(false);
	});

	it("refuses to resume a canceled plan that still carries cancelAtPeriodEnd", () => {
		expect(
			canResumePortalSubscription(
				subscription({ status: "canceled", cancelAtPeriodEnd: true }),
			),
		).toBe(false);
	});

	it("maps the subscription interval to a pricing interval", () => {
		expect(portalInterval(subscription({ interval: "year" }))).toBe("yearly");
		expect(portalInterval(subscription())).toBe("monthly");
		expect(portalInterval(undefined)).toBe("monthly");
	});
});

describe("portalPlanPrice", () => {
	it("uses the yearly price when asked and available", () => {
		expect(portalPlanPrice(plans[1]!, "yearly")).toEqual({
			amount: 200,
			interval: "yearly",
		});
	});

	it("stays monthly when the plan has no yearly price", () => {
		expect(portalPlanPrice(plans[0]!, "yearly")).toEqual({
			amount: 10,
			interval: "monthly",
		});
	});

	it("treats a yearly price of zero as available", () => {
		const free: PricingPlan = {
			id: "free",
			name: "Free",
			price: { monthly: 0, yearly: 0 },
			features: [],
		};
		expect(portalPlanPrice(free, "yearly")).toEqual({
			amount: 0,
			interval: "yearly",
		});
	});
});

describe("portalCurrentPlanId", () => {
	it("prefers the explicit id", () => {
		expect(portalCurrentPlanId(plans, subscription(), "starter")).toBe(
			"starter",
		);
	});

	it("matches the subscription's plan name", () => {
		expect(portalCurrentPlanId(plans, subscription(), undefined)).toBe("pro");
	});

	it("is undefined without plans or a match", () => {
		expect(portalCurrentPlanId(undefined, subscription(), undefined)).toBe(
			undefined,
		);
		expect(portalCurrentPlanId(plans, undefined, undefined)).toBe(undefined);
	});
});

describe("portalPlanFeatures", () => {
	it("lists each feature once in first-seen order", () => {
		expect(portalPlanFeatures(plans)).toEqual(["API", "Email", "SMS"]);
	});

	it("is empty without plans", () => {
		expect(portalPlanFeatures([])).toEqual([]);
	});
});

describe("payment methods", () => {
	it("prefers the full list over a single method", () => {
		const list = [{ id: "a" }];
		expect(portalPaymentMethods(list, { id: "b" })).toBe(list);
	});

	it("marks a lone method as default unless it says otherwise", () => {
		expect(portalPaymentMethods(undefined, { id: "b" })).toEqual([
			{ id: "b", isDefault: true },
		]);
		expect(
			portalPaymentMethods(undefined, { id: "b", isDefault: false }),
		).toEqual([{ id: "b", isDefault: false }]);
		expect(portalPaymentMethods(undefined, undefined)).toEqual([]);
	});

	it("picks the given method, then the default, then the first", () => {
		const methods = [{ id: "a" }, { id: "b", isDefault: true }];
		expect(portalPrimaryPaymentMethod(methods, { id: "c" })?.id).toBe("c");
		expect(portalPrimaryPaymentMethod(methods, undefined)?.id).toBe("b");
		expect(portalPrimaryPaymentMethod([{ id: "a" }], undefined)?.id).toBe("a");
		expect(portalPrimaryPaymentMethod([], undefined)).toBeUndefined();
	});

	it("labels a method by network, then its own label, then mobile money", () => {
		expect(
			portalMethodLabel({ label: "Card", network: { label: "M-Pesa" } }),
		).toBe("M-Pesa");
		expect(portalMethodLabel({ label: "Card" })).toBe("Card");
		expect(portalMethodLabel({})).toBe("Mobile money");
	});
});

describe("portalNextCharge", () => {
	const methods = [
		{ id: "pm_1", network: { label: "M-Pesa" }, detail: "+2547****678" },
		{
			id: "pm_2",
			network: { label: "M-Pesa" },
			detail: "+2547****321",
			isDefault: true,
		},
	];

	it("explains how to send the prompt to the saved number or the default at checkout", () => {
		expect(
			portalNextCharge(
				subscription({ nextChargeOn: "Feb 1, 2027", paymentMethodId: "pm_1" }),
				methods,
				labels,
			),
		).toBe(
			"Invoice email on Feb 1, 2027 for KES 2,000. Select Pay at checkout to send the M-Pesa prompt to +2547****678.",
		);
		expect(
			portalNextCharge(
				subscription({ nextChargeOn: "Feb 1, 2027", collection: "automatic" }),
				methods,
				labels,
			),
		).toBe(
			"Invoice email on Feb 1, 2027 for KES 2,000. Select Pay at checkout to send the M-Pesa prompt to +2547****321.",
		);
	});

	it("quotes the scheduled price in the renewal email after a downgrade", () => {
		expect(
			portalNextCharge(
				subscription({
					nextChargeOn: "Feb 1, 2027",
					scheduledPlan: {
						priceId: "starter",
						name: "Starter",
						amount: "KES 1,000",
						kind: "downgrade",
						effectiveOn: "Feb 1, 2027",
					},
				}),
				[],
				labels,
			),
		).toBe("Invoice email on Feb 1, 2027 for KES 1,000.");
	});

	it("keeps the current price if a later phase shares the renewal date on screen", () => {
		expect(
			portalNextCharge(
				subscription({
					nextChargeOn: "Feb 1, 2027",
					scheduledPlan: {
						priceId: "starter",
						name: "Starter",
						amount: "KES 1,000",
						kind: "downgrade",
						effectiveOn: "Feb 1, 2027",
						appliesAtNextCharge: false,
					},
				}),
				[],
				labels,
			),
		).toBe("Invoice email on Feb 1, 2027 for KES 2,000.");
	});

	it("says an invoice is issued for invoiced plans", () => {
		expect(
			portalNextCharge(
				subscription({ nextChargeOn: "Feb 1, 2027", collection: "invoice" }),
				[],
				labels,
			),
		).toBe("Invoice email on Feb 1, 2027 for KES 2,000.");
	});

	it("is null for a plan that cancels or has no next charge date", () => {
		expect(
			portalNextCharge(
				subscription({ nextChargeOn: "Feb 1, 2027", cancelAtPeriodEnd: true }),
				methods,
				labels,
			),
		).toBeNull();
		expect(portalNextCharge(subscription(), methods, labels)).toBeNull();
	});

	it("shows the renewal invoice without a phone when the saved method is missing or for another currency", () => {
		expect(
			portalNextCharge(
				subscription({ nextChargeOn: "Feb 1, 2027", paymentMethodId: "pm_9" }),
				methods,
				labels,
			),
		).toBe("Invoice email on Feb 1, 2027 for KES 2,000.");
		expect(
			portalNextCharge(
				subscription({
					nextChargeOn: "Feb 1, 2027",
					currency: "USD",
					amount: "USD 20",
				}),
				[{ ...methods[1]!, currency: "KES" }],
				labels,
			),
		).toBe("Invoice email on Feb 1, 2027 for USD 20.");
	});
});

describe("portalBillingRows", () => {
	it("is empty without details", () => {
		expect(portalBillingRows(undefined, labels)).toEqual([]);
	});

	it("keeps every row, including missing optional values", () => {
		expect(
			portalBillingRows({ name: "Amina", email: "a@b.co" }, labels),
		).toEqual([
			["Name", "Amina"],
			["Email", "a@b.co"],
			["Phone", undefined],
			["Address", undefined],
		]);
	});
});

describe("invoices", () => {
	const invoices = [
		invoice("1", "paid"),
		invoice("2", "open"),
		invoice("3", "overdue"),
		invoice("4", "void"),
	];

	it("treats open and overdue invoices as outstanding", () => {
		expect(isPortalInvoiceOutstanding("open")).toBe(true);
		expect(isPortalInvoiceOutstanding("overdue")).toBe(true);
		expect(isPortalInvoiceOutstanding("paid")).toBe(false);
		expect(isPortalInvoiceOutstanding("void")).toBe(false);
	});

	it("counts outstanding invoices unless the summary gives a count", () => {
		expect(portalOpenInvoiceCount(invoices, undefined)).toBe(2);
		expect(
			portalOpenInvoiceCount(invoices, { paidThisYear: "x", openCount: 0 }),
		).toBe(0);
		expect(portalOpenInvoiceCount([], undefined)).toBe(0);
	});

	it("filters by status group", () => {
		const ids = (filter: "all" | "paid" | "open") =>
			filterPortalInvoices(invoices, filter).map((item) => item.id);
		expect(ids("all")).toEqual(["1", "2", "3", "4"]);
		expect(ids("paid")).toEqual(["1"]);
		expect(ids("open")).toEqual(["2", "3"]);
	});

	it("lists the filters in display order", () => {
		expect(portalInvoiceFilters(labels)).toEqual([
			{ id: "all", label: "All" },
			{ id: "paid", label: "Paid" },
			{ id: "open", label: "Open" },
		]);
	});
});

describe("portalCountNote", () => {
	const rules = new Intl.PluralRules("en");

	it("uses the singular copy for one", () => {
		expect(
			portalCountNote(rules, 1, labels.paidInvoicesOne, labels.paidInvoices),
		).toBe("1 paid invoice");
	});

	it("fills the count into the plural copy", () => {
		expect(
			portalCountNote(rules, 0, labels.openInvoicesOne, labels.openInvoices),
		).toBe("0 open invoices");
		expect(
			portalCountNote(rules, 12, labels.openInvoicesOne, labels.openInvoices),
		).toBe("12 open invoices");
	});
});

describe("accessible labels", () => {
	it("builds the invoice and plan action labels", () => {
		expect(portalViewInvoiceLabel(labels, "INV-7")).toBe("View invoice INV-7");
		expect(portalPayInvoiceLabel(labels, "INV-7")).toBe(
			"Pay now, invoice INV-7",
		);
		expect(portalSubscribeLabel(labels, "Pro")).toBe("Subscribe to Pro");
		expect(portalCheckoutPlanLabel("Pro")).toBe("Pro plan");
	});
});

describe("revealPortalNavItem", () => {
	const nav = (scrollLeft: number) => ({
		scrollLeft,
		scrollWidth: 600,
		clientWidth: 300,
	});
	const item = (offsetLeft: number) => ({ offsetLeft, offsetWidth: 80 });

	it("scrolls an item past either edge into view, clear of the fade", () => {
		const wrap = nav(0);
		revealPortalNavItem(wrap, item(400));
		expect(wrap.scrollLeft).toBe(400 + 80 + 40 - 300);
		revealPortalNavItem(wrap, item(20));
		expect(wrap.scrollLeft).toBe(0);
	});

	it("leaves a visible item and a nav that does not scroll alone", () => {
		const wrap = nav(100);
		revealPortalNavItem(wrap, item(200));
		expect(wrap.scrollLeft).toBe(100);
		const fits = { scrollLeft: 0, scrollWidth: 300, clientWidth: 300 };
		revealPortalNavItem(fits, item(400));
		expect(fits.scrollLeft).toBe(0);
	});
});

describe("portalBalanceLines and portalChargeableSavedMethods", () => {
	it("formats one line per currency and never sums across currencies", () => {
		expect(portalBalanceLines({ KES: 150_000, USD: 2_500 }, "en-US")).toEqual([
			{
				currency: "KES",
				name: "Kenyan Shilling",
				amount: 150_000,
				formatted: "KES 1,500.00",
			},
			{
				currency: "USD",
				name: "US Dollar",
				amount: 2_500,
				formatted: "USD 25.00",
			},
		]);
		expect(
			portalBalanceLines(
				[
					{ currency: "KES", amount: 0 },
					{ currency: "USD", amount: 500 },
				],
				"en-US",
			),
		).toEqual([
			{
				currency: "KES",
				name: "Kenyan Shilling",
				amount: 0,
				formatted: "KES 0.00",
			},
			{
				currency: "USD",
				name: "US Dollar",
				amount: 500,
				formatted: "USD 5.00",
			},
		]);
	});

	it("returns chargeable saved methods with the default first and skips non-chargeable ones", () => {
		const methods = portalChargeableSavedMethods([
			{ id: "pm_2", label: "Airtel", detail: "0733•••111" },
			{ id: "pm_non", label: "Wallet", chargeable: false },
			{
				id: "pm_1",
				label: "M-Pesa",
				detail: "+254 •••• 678",
				isDefault: true,
			},
		]);
		expect(methods.map((method) => method.id)).toEqual(["pm_1", "pm_2"]);
		expect(methods[0]).toEqual({
			id: "pm_1",
			label: "M-Pesa",
			detail: "+254 •••• 678",
			icon: undefined,
			currency: undefined,
		});
	});
});

describe("portalStablecoinLines", () => {
	it("joins assets and networks as alternatives", () => {
		expect(
			portalStablecoinLines(
				{ assets: ["USDC", "USDT"], networks: ["Base", "Solana", "Tron"] },
				labels,
				"en",
			),
		).toEqual({
			assets: "USDC or USDT",
			networks: "Base, Solana, or Tron",
			wallet: "Invoices are paid from a wallet on Base, Solana, or Tron",
		});
	});

	it("names a single asset and network on its own", () => {
		expect(
			portalStablecoinLines(
				{ assets: ["USDC"], networks: ["Base"] },
				labels,
				"en",
			).assets,
		).toBe("USDC");
	});
});

describe("portalMethodGroups", () => {
	it("groups methods by network and currency with the default first", () => {
		const groups = portalMethodGroups([
			{ id: "a", label: "M-Pesa", currency: "KES", detail: "…321" },
			{ id: "b", label: "Airtel", currency: "KES", detail: "…555" },
			{
				id: "c",
				label: "M-Pesa",
				currency: "KES",
				detail: "…678",
				isDefault: true,
			},
		]);
		expect(
			groups.map((group) => [
				group.label,
				group.currency,
				group.methods.map((method) => method.id),
			]),
		).toEqual([
			["M-Pesa", "KES", ["c", "a"]],
			["Airtel", "KES", ["b"]],
		]);
	});

	it("returns no groups for no methods", () => {
		expect(portalMethodGroups([])).toEqual([]);
	});
});
