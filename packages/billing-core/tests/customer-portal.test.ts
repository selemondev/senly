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
		).toEqual(["overview", "payment-methods", "invoices"]);
	});

	it("places plans after overview and usage last", () => {
		expect(portalNav(labels, { plans: true, usage: true })).toEqual([
			{ id: "overview", label: "Overview" },
			{ id: "plans", label: "Plans" },
			{ id: "payment-methods", label: "Payment methods" },
			{ id: "invoices", label: "Invoices" },
			{ id: "usage", label: "Usage" },
		]);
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
		expect(portalBalanceLines({ KES: 150_000, USD: 2_500 })).toEqual([
			{ currency: "KES", amount: 150_000, formatted: "KES 1,500.00" },
			{ currency: "USD", amount: 2_500, formatted: "USD 25.00" },
		]);
		expect(
			portalBalanceLines([
				{ currency: "KES", amount: 0 },
				{ currency: "USD", amount: 500 },
			]),
		).toEqual([
			{ currency: "KES", amount: 0, formatted: "KES 0.00" },
			{ currency: "USD", amount: 500, formatted: "USD 5.00" },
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
