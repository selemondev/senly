import { createHmac } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { signBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import { signCustomerPortalToken } from "@/core/customer-portal/session-token";
import { deriveInstanceKey } from "@/core/security/instance-key";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const DAY_SECONDS = 86_400;

type Session = {
	id: string;
	object: string;
	customer_id: string;
	expires_at: number;
	revoked_at: number | null;
	token: string;
	url: string;
};
type ErrorBody = { error: { code: string } };
type SessionCreateBody = { customer_id: string; expires_in?: number };

describe.skipIf(unavailable !== null)(
	"benefit portal sessions expire and can be revoked (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const customer = async () => {
			seq += 1;
			const created = await app.request<{ id: string }>("POST", "/customers", {
				email: `benefit-portal-${seq}-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
				first_name: "Wanjiru",
				last_name: "Kamau",
				phone_number: `+25471500${String(seq).padStart(4, "0")}`,
			});
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			return created.json;
		};

		const sessionFor = async (customerId: string, expiresIn?: number) => {
			const payload: SessionCreateBody = {
				customer_id: customerId,
			};
			if (expiresIn !== undefined) {
				payload.expires_in = expiresIn;
			}
			const created = await app.request<Session>(
				"POST",
				"/benefits/portal/sessions",
				payload,
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			return created.json;
		};

		const portal = (token: string) =>
			app.request<{ customer?: { id: string } } & ErrorBody>(
				"GET",
				`/benefits/portal/${token}`,
			);

		it("a created session opens the customer's portal and expires 30 days later by default", async () => {
			const buyer = await customer();
			const before = Math.floor(Date.now() / 1000);

			const session = await sessionFor(buyer.id);
			const opened = await portal(session.token);

			expect(session).toMatchObject({
				object: "benefit_portal_session",
				customer_id: buyer.id,
				revoked_at: null,
			});
			expect(session.id).toMatch(/^bps_/);
			expect(session.url).toContain(`/benefits/${session.token}`);
			expect(session.expires_at).toBeGreaterThanOrEqual(
				before + 30 * DAY_SECONDS,
			);
			expect(session.expires_at).toBeLessThanOrEqual(
				before + 30 * DAY_SECONDS + 60,
			);
			expect([opened.status, opened.json.customer?.id]).toEqual([
				200,
				buyer.id,
			]);
		}, 120_000);

		it("a revoked session answers 404 BENEFIT_PORTAL_NOT_FOUND on the portal and on file downloads, and a second revoke changes nothing", async () => {
			const buyer = await customer();
			const session = await sessionFor(buyer.id);

			const revoked = await app.request<Session>(
				"POST",
				`/benefits/portal/sessions/${session.id}/revoke`,
				{},
			);
			const again = await app.request<Session>(
				"POST",
				`/benefits/portal/sessions/${session.id}/revoke`,
				{},
			);
			const opened = await portal(session.token);
			const download = await app.request<ErrorBody>(
				"GET",
				`/benefits/portal/${session.token}/files/bfi_${crypto.randomUUID()}`,
			);

			expect(revoked.status).toBe(200);
			expect(revoked.json.revoked_at).toEqual(expect.any(Number));
			expect(again.json.revoked_at).toBe(revoked.json.revoked_at);
			expect([opened.status, opened.json.error.code]).toEqual([
				404,
				"BENEFIT_PORTAL_NOT_FOUND",
			]);
			expect([download.status, download.json.error.code]).toEqual([
				404,
				"BENEFIT_PORTAL_NOT_FOUND",
			]);
		}, 120_000);

		it("an expired session answers 401 BENEFIT_PORTAL_SESSION_EXPIRED", async () => {
			const buyer = await customer();
			const expiresAt = new Date(Date.now() - 60_000);
			const row = await app.context.internalAdapter.createPortalSession(
				"benefits",
				{
					customer_id: buyer.id,
					expires_at: expiresAt,
				},
			);
			const token = signBenefitPortalToken(
				{ sessionId: row.id, expiresAt: row.expires_at },
				app.context.secret,
			);

			const opened = await portal(token);

			expect([opened.status, opened.json.error.code]).toEqual([
				401,
				"BENEFIT_PORTAL_SESSION_EXPIRED",
			]);
		}, 120_000);

		it("a token for a session that does not exist answers 404 BENEFIT_PORTAL_NOT_FOUND even when signed with the instance secret", async () => {
			const token = signBenefitPortalToken(
				{
					sessionId: `bps_${crypto.randomUUID()}`,
					expiresAt: Math.floor(Date.now() / 1000) + DAY_SECONDS,
				},
				app.context.secret,
			);

			const opened = await portal(token);

			expect([opened.status, opened.json.error.code]).toEqual([
				404,
				"BENEFIT_PORTAL_NOT_FOUND",
			]);
		}, 120_000);

		it.each([
			[
				"derived key",
				(secret: string) => deriveInstanceKey(secret, "benefit-portal-token"),
			],
			["raw instance secret", (secret: string) => secret],
		])(
			"the old stateless customer token signed with the %s answers 404 BENEFIT_PORTAL_NOT_FOUND",
			async (_label, keyFor) => {
				const buyer = await customer();
				const signature = createHmac("sha256", keyFor(app.context.secret))
					.update(`benefit-portal:${buyer.id}`)
					.digest("hex");

				const opened = await portal(`${buyer.id}.${signature}`);

				expect([opened.status, opened.json.error.code]).toEqual([
					404,
					"BENEFIT_PORTAL_NOT_FOUND",
				]);
			},
			120_000,
		);

		it("revoking an unknown session answers 404 BENEFIT_PORTAL_SESSION_NOT_FOUND", async () => {
			const revoked = await app.request<ErrorBody>(
				"POST",
				`/benefits/portal/sessions/bps_${crypto.randomUUID()}/revoke`,
				{},
			);

			expect([revoked.status, revoked.json.error.code]).toEqual([
				404,
				"BENEFIT_PORTAL_SESSION_NOT_FOUND",
			]);
		}, 120_000);

		it("creating a session for an unknown customer answers 404 CUSTOMER_NOT_FOUND", async () => {
			const created = await app.request<ErrorBody>(
				"POST",
				"/benefits/portal/sessions",
				{ customer_id: `cus_${crypto.randomUUID()}` },
			);

			expect([created.status, created.json.error.code]).toEqual([
				404,
				"CUSTOMER_NOT_FOUND",
			]);
		}, 120_000);

		it("a benefits session does not open the customer portal and a customer portal session does not open the benefits page", async () => {
			const buyer = await customer();
			const benefits = await sessionFor(buyer.id);
			const billing = await app.request<Session>(
				"POST",
				"/customer_portal/sessions",
				{ customer_id: buyer.id },
			);
			expect(billing.status, JSON.stringify(billing.json)).toBe(201);
			expect(billing.json.id).toMatch(/^cps_/);

			const benefitsAsBilling = signCustomerPortalToken(
				{
					sessionId: benefits.id,
					customerId: buyer.id,
					expiresAt: benefits.expires_at,
				},
				app.context.secret,
			);
			const billingAsBenefits = signBenefitPortalToken(
				{ sessionId: billing.json.id, expiresAt: billing.json.expires_at },
				app.context.secret,
			);
			const customerPortal = await app.request<ErrorBody>(
				"GET",
				`/customer_portal/${benefitsAsBilling}`,
			);
			const benefitsPortal = await portal(billingAsBenefits);

			expect([customerPortal.status, customerPortal.json.error.code]).toEqual([
				404,
				"CUSTOMER_PORTAL_SESSION_NOT_FOUND",
			]);
			expect([benefitsPortal.status, benefitsPortal.json.error.code]).toEqual([
				404,
				"BENEFIT_PORTAL_NOT_FOUND",
			]);
			expect(
				await app.context.internalAdapter.findPortalSessionById(
					"billing",
					benefits.id.replace(/^bps_/, "cps_"),
				),
			).toBeNull();
			expect(
				(await portal(benefits.token)).status,
				"the benefits link itself still opens",
			).toBe(200);
		}, 120_000);

		it("revoking every customer portal session leaves the customer's benefits links working", async () => {
			const buyer = await customer();
			const benefits = await sessionFor(buyer.id);
			await app.request("POST", "/customer_portal/sessions", {
				customer_id: buyer.id,
			});

			const revoked = await app.request<{ revoked: number }>(
				"POST",
				"/customer_portal/sessions/revoke_all",
				{ customer_id: buyer.id },
			);
			const opened = await portal(benefits.token);

			expect([revoked.status, revoked.json.revoked]).toEqual([200, 1]);
			expect([opened.status, opened.json.customer?.id]).toEqual([
				200,
				buyer.id,
			]);
		}, 120_000);
	},
);
