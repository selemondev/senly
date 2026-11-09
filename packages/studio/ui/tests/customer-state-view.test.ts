import { describe, expect, it } from "vitest";

import type {
	CustomerStateBenefit,
	CustomerStateGrant,
} from "../../src/lanes/domain/contract";
import { DomainLaneError } from "../src/lib/domain-client";
import {
	accessView,
	newestGrant,
	otherGrantsLabel,
	sourceView,
	stateUnavailableNote,
} from "../src/routes/customers/customer-state-view";

const base = {
	benefitId: "ben_0199a0a0-0000-7000-8000-000000000101",
	slug: "pro",
	name: "Pro",
	grants: [],
};

const subscriptionGrant = (
	id: string,
	grantedAt: string,
	cancelAtPeriodEnd = false,
): CustomerStateGrant => ({
	id,
	grantedAt,
	source: {
		kind: "subscription",
		subscriptionId: "sub_0199a0a0-0000-7000-8000-000000000301",
		status: "ACTIVE",
		currentPeriodEnd: "2026-11-25T00:00:00.000Z",
		cancelAtPeriodEnd,
	},
});

const paymentGrant = (id: string, grantedAt: string): CustomerStateGrant => ({
	id,
	grantedAt,
	source: {
		kind: "payment",
		paymentIntentId: "pi_0199a0a0-0000-7000-8000-000000000401",
	},
});

describe("current benefits access", () => {
	it("shows the customer's whole balance with grouped thousands and the meter", () => {
		const benefit: CustomerStateBenefit = {
			...base,
			type: "CREDITS",
			meterSlug: "api-calls",
			units: 10000,
			available: 1250,
			credits: [],
		};
		expect(accessView(benefit)).toEqual({
			kind: "credits",
			balance: "1,250 left",
			meterSlug: "api-calls",
			credits: [],
		});
	});

	it("counts files with a full plural and sums their sizes", () => {
		const file = (id: string, size: number) => ({
			id,
			filename: `${id}.pdf`,
			size,
		});
		expect(
			accessView({
				...base,
				type: "FILE_DOWNLOADS",
				files: [file("bfi_1", 1024)],
			}),
		).toEqual({ kind: "files", count: "1 file", size: "1 kB" });
		expect(
			accessView({
				...base,
				type: "FILE_DOWNLOADS",
				files: [file("bfi_1", 1024 * 1024), file("bfi_2", 512 * 1024)],
			}),
		).toEqual({ kind: "files", count: "2 files", size: "1.5 MB" });
		expect(
			accessView({ ...base, type: "FILE_DOWNLOADS", files: [] }),
		).toMatchObject({ count: "0 files" });
	});

	it("labels each delivery by whether the account is linked", () => {
		expect(
			accessView({
				...base,
				type: "DISCORD",
				deliveries: [
					{ grantId: "bgr_1", status: "DELIVERED", linked: true },
					{ grantId: "bgr_2", status: "PENDING", linked: false },
				],
			}),
		).toEqual({
			kind: "deliveries",
			deliveries: [
				{ grantId: "bgr_1", status: "DELIVERED", linked: "Account linked" },
				{ grantId: "bgr_2", status: "PENDING", linked: "Account not linked" },
			],
		});
	});

	it("keeps each license key's status and expiry", () => {
		expect(
			accessView({
				...base,
				type: "LICENSE_KEYS",
				licenseKeys: [
					{
						id: "lk_1",
						grantId: "bgr_1",
						displayKey: "PRO-****-7F3A",
						status: "REVOKED",
						expiresAt: null,
					},
				],
			}),
		).toEqual({
			kind: "keys",
			keys: [
				{
					id: "lk_1",
					displayKey: "PRO-****-7F3A",
					status: "REVOKED",
					expiresAt: null,
				},
			],
		});
	});

	it("shows a feature flag and nothing for a custom benefit", () => {
		expect(accessView({ ...base, type: "FEATURE_FLAG", flag: "beta" })).toEqual(
			{ kind: "flag", flag: "beta" },
		);
		expect(accessView({ ...base, type: "CUSTOM" })).toEqual({ kind: "none" });
	});
});

describe("current benefits source", () => {
	it("picks the newest grant whatever the order", () => {
		const older = paymentGrant("bgr_old", "2026-09-01T00:00:00.000Z");
		const newer = subscriptionGrant("bgr_new", "2026-10-01T00:00:00.000Z");
		expect(newestGrant([newer, older])).toBe(newer);
		expect(newestGrant([older, newer])).toBe(newer);
		expect(newestGrant([])).toBeNull();
	});

	it("says a subscription renews, or ends when it cancels at period end", () => {
		expect(
			sourceView(subscriptionGrant("bgr_1", "2026-10-01T00:00:00.000Z")),
		).toMatchObject({ kind: "subscription", periodLabel: "Renews" });
		expect(
			sourceView(subscriptionGrant("bgr_1", "2026-10-01T00:00:00.000Z", true)),
		).toMatchObject({
			kind: "subscription",
			periodLabel: "Ends",
			periodEnd: "2026-11-25T00:00:00.000Z",
		});
		expect(
			sourceView(paymentGrant("bgr_2", "2026-10-01T00:00:00.000Z")),
		).toEqual({
			kind: "payment",
			id: "pi_0199a0a0-0000-7000-8000-000000000401",
		});
	});

	it("names how many other grants the benefit has", () => {
		expect(otherGrantsLabel(1)).toBeNull();
		expect(otherGrantsLabel(2)).toBe("+1 more grant");
		expect(otherGrantsLabel(4)).toBe("+3 more grants");
	});
});

describe("current benefits unavailable", () => {
	it("turns an older core's missing state into a note with the lane's message", () => {
		const message = "Upgrade @senly/core.";
		expect(
			stateUnavailableNote(
				new DomainLaneError("customer_state_unavailable", message, 404),
			),
		).toBe(message);
	});

	it("leaves every other failure to the error panel", () => {
		expect(
			stateUnavailableNote(
				new DomainLaneError("domain_unavailable", "No context.", 501),
			),
		).toBeNull();
		expect(stateUnavailableNote(new Error("socket hang up"))).toBeNull();
	});
});
