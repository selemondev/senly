import { ApiError, EndpointError } from "@senly/errors";
import { BenefitType, EventsEnum } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { updateLicenseKey } from "@/core/api/routes/license-keys/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { stripPrefix } from "@/core/db/utils";
import type { LicenseKeyResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type PatchBody = {
	status?: "GRANTED" | "DISABLED" | "REVOKED";
	limit_activations?: number | null;
	limit_usage?: number | null;
	expires_at?: number | null;
};

type Patched =
	| { ok: true; status: number; key: LicenseKeyResponse }
	| { ok: false; status: number; code: string };

type KeyUpdatedData = {
	license_key: Omit<LicenseKeyResponse, "key">;
	previous_attributes: Partial<Omit<LicenseKeyResponse, "key">>;
};

const EXPIRES_AT = 2_000_000_000;

describe.skipIf(skip !== null)(
	"license key PATCH events (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "license-key-update-events",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const seedKey = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `license-update-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: `License ${seq}`,
				slug: `license-update-${Date.now()}-${seq}`,
				properties: {},
			});
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [benefit.id],
			});
			const [grant] =
				await kit.internalAdapter.findGrantedBenefitGrantsByCustomer(
					customer.id,
				);
			const [license] = await kit.internalAdapter.findLicenseKeysByGrant(
				grant?.id ?? "",
			);
			if (!license) throw new Error("no license key was issued");
			return { customerId: customer.id, license };
		};

		const patch = async (id: string, body: PatchBody): Promise<Patched> => {
			try {
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				const endpoint = updateLicenseKey(rateLimiters) as DirectEndpoint;
				const response = await endpoint({
					method: "PATCH",
					params: { id },
					body,
					context,
					request: new Request("https://merchant.example.com", {
						method: "PATCH",
					}),
					asResponse: true,
				});
				if (!(response instanceof Response)) {
					throw new Error("Expected Response");
				}
				// SAFETY: updateLicenseKey responds with a serialized LicenseKeyResponse.
				const key = (await response.json()) as LicenseKeyResponse;
				return {
					ok: true,
					status: response.status,
					key,
				};
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (!(cause instanceof ApiError)) throw cause;
				return {
					ok: false,
					status: Number(cause.statusCode),
					code: String(cause.errorCode),
				};
			}
		};

		const keyEvents = async (licenseId: string) => {
			const { rows } = await kit.pool.query<{ data: KeyUpdatedData }>(
				`select data from events where type = $1 and data->'license_key'->>'id' = $2`,
				[EventsEnum.LICENSE_KEY_UPDATED, licenseId],
			);
			return rows.map((row) => row.data);
		};

		const keyEventJson = async (licenseId: string) => {
			const { rows } = await kit.pool.query<{ json: string }>(
				`select data::text as json from events where type = $1 and data->'license_key'->>'id' = $2`,
				[EventsEnum.LICENSE_KEY_UPDATED, licenseId],
			);
			return rows.map((row) => row.json);
		};

		const stateEvents = async (customerId: string) => {
			const { rows } = await kit.pool.query<{
				data: { customer_id: string; version: number };
			}>(
				`select data from events where type = $1 and data->>'customer_id' = $2
				 order by (data->>'version')::int`,
				[EventsEnum.CUSTOMER_STATE_CHANGED, customerId],
			);
			return rows.map((row) => row.data);
		};

		const stateVersion = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ state_version: number }>(
				"select state_version from customers where id = $1",
				[stripPrefix(customerId)],
			);
			return rows[0]?.state_version;
		};

		test("a PATCH of status, expires_at and limits writes one license_key.updated with previous_attributes and one customer.state_changed", async () => {
			const { customerId, license } = await seedKey();
			const versionBefore = await stateVersion(customerId);
			const stateBefore = (await stateEvents(customerId)).length;

			const result = await patch(license.id, {
				status: "DISABLED",
				expires_at: EXPIRES_AT,
				limit_activations: 3,
				limit_usage: 100,
			});

			expect(result).toMatchObject({ ok: true, status: 200 });
			const events = await keyEvents(license.id);
			expect(events).toHaveLength(1);
			expect(events[0]?.previous_attributes).toEqual({
				status: "GRANTED",
				expires_at: null,
				limit_activations: null,
				limit_usage: null,
			});
			expect(events[0]?.license_key).toMatchObject({
				id: license.id,
				status: "DISABLED",
				expires_at: EXPIRES_AT,
				limit_activations: 3,
				limit_usage: 100,
			});

			const state = await stateEvents(customerId);
			expect(state).toHaveLength(stateBefore + 1);
			expect(await stateVersion(customerId)).toBe((versionBefore ?? 0) + 1);
			expect(state.at(-1)).toEqual({
				customer_id: customerId,
				version: (versionBefore ?? 0) + 1,
			});
		}, 30_000);

		test("license_key.updated never carries the raw key", async () => {
			const { license } = await seedKey();

			expect(
				await patch(license.id, { status: "DISABLED", limit_usage: 10 }),
			).toMatchObject({ ok: true, status: 200 });

			const [event] = await keyEvents(license.id);
			expect(event?.license_key).not.toHaveProperty("key");
			expect(event?.previous_attributes).not.toHaveProperty("key");
			const json = await keyEventJson(license.id);
			expect(json).toHaveLength(1);
			expect(json[0]).not.toContain(license.key);
			expect(json[0]).not.toMatch(/"key"\s*:/);
		}, 30_000);

		test("a PATCH on a soft-deleted customer's key succeeds without customer.state_changed", async () => {
			const { customerId, license } = await seedKey();
			await kit.internalAdapter.deleteCustomer(customerId);
			const versionBefore = await stateVersion(customerId);
			const stateBefore = (await stateEvents(customerId)).length;

			const result = await patch(license.id, { limit_usage: 25 });

			expect(result).toMatchObject({
				ok: true,
				status: 200,
				key: { id: license.id, limit_usage: 25 },
			});
			expect(
				(await keyEvents(license.id)).map((event) => event.previous_attributes),
			).toEqual([{ limit_usage: null }]);
			expect(await stateEvents(customerId)).toHaveLength(stateBefore);
			expect(await stateVersion(customerId)).toBe(versionBefore);
		}, 30_000);

		test.each([
			[{ status: "DISABLED" }, { status: "GRANTED" }],
			[{ expires_at: EXPIRES_AT }, { expires_at: null }],
			[{ limit_activations: 5 }, { limit_activations: null }],
			[{ limit_usage: 50 }, { limit_usage: null }],
		] as const)(
			"PATCH %o alone writes one license_key.updated with previous %o and one customer.state_changed",
			async (body, previous) => {
				const { customerId, license } = await seedKey();
				const stateBefore = (await stateEvents(customerId)).length;

				expect(await patch(license.id, body)).toMatchObject({
					ok: true,
					status: 200,
				});

				const events = await keyEvents(license.id);
				expect(events.map((event) => event.previous_attributes)).toEqual([
					previous,
				]);
				expect(await stateEvents(customerId)).toHaveLength(stateBefore + 1);
			},
			30_000,
		);

		test("a PATCH that changes nothing writes no event and keeps state_version", async () => {
			const { customerId, license } = await seedKey();
			const versionBefore = await stateVersion(customerId);
			const stateBefore = (await stateEvents(customerId)).length;

			const result = await patch(license.id, { status: "GRANTED" });

			expect(result).toMatchObject({
				ok: true,
				status: 200,
				key: { id: license.id, status: "GRANTED" },
			});
			expect(await keyEvents(license.id)).toEqual([]);
			expect(await stateEvents(customerId)).toHaveLength(stateBefore);
			expect(await stateVersion(customerId)).toBe(versionBefore);
		}, 30_000);

		test("a rejected PATCH rolls back its customer.state_changed", async () => {
			const { customerId, license } = await seedKey();
			expect(await patch(license.id, { status: "REVOKED" })).toMatchObject({
				ok: true,
			});
			const versionAfterRevoke = await stateVersion(customerId);
			const stateAfterRevoke = (await stateEvents(customerId)).length;

			const rejected = await patch(license.id, { limit_usage: 10 });

			expect(rejected).toEqual({
				ok: false,
				status: 409,
				code: "LICENSE_KEY_REVOKED_IMMUTABLE",
			});
			expect(await keyEvents(license.id)).toHaveLength(1);
			expect(await stateEvents(customerId)).toHaveLength(stateAfterRevoke);
			expect(await stateVersion(customerId)).toBe(versionAfterRevoke);
		}, 30_000);

		test("concurrent PATCHes of one key serialize", async () => {
			const { customerId, license } = await seedKey();
			const versionBefore = (await stateVersion(customerId)) ?? 0;
			const limits = [11, 12, 13, 14, 15, 16, 17, 18];

			const results = await Promise.all(
				limits.map((limit_usage) => patch(license.id, { limit_usage })),
			);

			expect(results.every((result) => result.ok)).toBe(true);
			const events = await keyEvents(license.id);
			expect(events).toHaveLength(limits.length);

			const stored = await kit.internalAdapter.findLicenseKeyById(license.id);
			const byValue = (a: number | null, b: number | null) =>
				(a ?? 0) - (b ?? 0);
			const seen = events
				.map((event) => event.previous_attributes.limit_usage ?? null)
				.sort(byValue);
			const expected = [
				null,
				...limits.filter((limit) => limit !== stored?.limit_usage),
			].sort(byValue);
			expect(seen).toEqual(expected);

			const versions = (await stateEvents(customerId))
				.map((event) => event.version)
				.filter((version) => version > versionBefore);
			expect(versions).toEqual(
				limits.map((_, index) => versionBefore + index + 1),
			);
		}, 30_000);

		test("concurrent identical status PATCHes write one license_key.updated", async () => {
			const { customerId, license } = await seedKey();
			const stateBefore = (await stateEvents(customerId)).length;

			const results = await Promise.all(
				Array.from({ length: 6 }, () =>
					patch(license.id, { status: "DISABLED" }),
				),
			);

			expect(
				results.map((result) => (result.ok ? result.key.status : result.code)),
			).toEqual(Array.from({ length: 6 }, () => "DISABLED"));
			const events = await keyEvents(license.id);
			expect(events.map((event) => event.previous_attributes)).toEqual([
				{ status: "GRANTED" },
			]);
			expect(await stateEvents(customerId)).toHaveLength(stateBefore + 1);
		}, 30_000);
	},
);
