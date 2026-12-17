import { ApiError, EndpointError } from "@senly/errors";
import { BenefitType, EventsEnum } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	reissueLicenseKey,
	updateLicenseKey,
	validateLicenseKey,
} from "@/core/api/routes/license-keys/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import type { LicenseKeyResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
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
	validate: passthrough,
});

type PatchBody = {
	status?: "GRANTED" | "DISABLED" | "REVOKED";
	limit_activations?: number | null;
	limit_usage?: number | null;
	expires_at?: number | null;
};

type ValidationBody = {
	valid: boolean;
	code?: string;
};

type Outcome<T = LicenseKeyResponse> =
	| { ok: true; status: number; body: T }
	| { ok: false; status: number; code: string };

const EXPIRES_AT = 2_000_000_000;

describe.skipIf(skip !== null)("license key reissue (real PostgreSQL)", () => {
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
			requestId: "license-key-reissue",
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

	const call = async <T = LicenseKeyResponse>(
		endpoint: DirectEndpoint,
		input: DirectEndpointInput,
	): Promise<Outcome<T>> => {
		try {
			const response = await endpoint({
				method: "POST",
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
				...input,
			});
			if (!(response instanceof Response)) {
				throw new Error("Expected Response");
			}
			// SAFETY: the route returns JSON matching the endpoint's declared response shape.
			const body = (await response.json()) as T;
			return {
				ok: true,
				status: response.status,
				body,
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

	const reissue = (id: string) => {
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
		const endpoint = reissueLicenseKey(rateLimiters) as DirectEndpoint;
		return call(endpoint, { params: { id } });
	};

	const patch = (id: string, body: PatchBody) => {
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
		const endpoint = updateLicenseKey(rateLimiters) as DirectEndpoint;
		return call(endpoint, {
			method: "PATCH",
			params: { id },
			body,
		});
	};

	const validate = async (key: string) => {
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
		const endpoint = validateLicenseKey(rateLimiters) as DirectEndpoint;
		const outcome = await call<ValidationBody>(endpoint, {
			body: { key, increment_usage: 0 },
		});
		if (!outcome.ok) throw new Error(outcome.code);
		return outcome.body;
	};

	const seedKey = async () => {
		seq += 1;
		const customer = await kit.internalAdapter.createCustomer({
			email: `license-reissue-${Date.now()}-${seq}@example.com`,
			first_name: "Akinyi",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		const benefit = await kit.internalAdapter.createBenefit({
			type: BenefitType.LICENSE_KEYS,
			name: `Reissue ${seq}`,
			slug: `license-reissue-${Date.now()}-${seq}`,
			properties: { prefix: "ACME", limit_activations: 5 },
		});
		await grantBenefitsForPurchase(context, {
			customerId: customer.id,
			benefitIds: [benefit.id],
		});
		const [grant] =
			await kit.internalAdapter.findGrantedBenefitGrantsByCustomer(customer.id);
		const [license] = await kit.internalAdapter.findLicenseKeysByGrant(
			grant?.id ?? "",
		);
		if (!license) throw new Error("no license key was issued");
		return { grantId: grant?.id ?? "", license };
	};

	const updatedEvents = async (licenseId: string) => {
		const { rows } = await kit.pool.query<{
			data: { previous_attributes: { status?: string } };
		}>(
			`select data from events where type = $1 and data->'license_key'->>'id' = $2`,
			[EventsEnum.LICENSE_KEY_UPDATED, licenseId],
		);
		return rows.map((row) => row.data);
	};

	test("returns a new key on the same grant with the same limits and expiry", async () => {
		const { grantId, license } = await seedKey();
		await patch(license.id, { limit_usage: 1000, expires_at: EXPIRES_AT });

		const result = await reissue(license.id);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.status).toBe(201);
		expect(result.body.id).not.toBe(license.id);
		expect(result.body.key).not.toBe(license.key);
		expect(result.body.key.startsWith("ACME-")).toBe(true);
		expect(result.body).toMatchObject({
			benefit_grant_id: grantId,
			customer_id: license.customer_id,
			status: "GRANTED",
			limit_activations: 5,
			limit_usage: 1000,
			expires_at: EXPIRES_AT,
			usage: 0,
		});
		expect((await validate(result.body.key)).valid).toBe(true);
	});

	test("revokes the old key, answers LICENSE_KEY_REVOKED on validation and sends license_key.updated", async () => {
		const { license } = await seedKey();

		await reissue(license.id);

		expect(await validate(license.key)).toMatchObject({
			valid: false,
			code: "LICENSE_KEY_REVOKED",
		});
		const events = await updatedEvents(license.id);
		expect(events).toHaveLength(1);
		expect(events[0]?.previous_attributes).toEqual({ status: "GRANTED" });
		const stored = await kit.internalAdapter.findLicenseKeyById(license.id);
		expect(stored?.status).toBe("REVOKED");
	});

	test("refuses to reissue a revoked key", async () => {
		const { license } = await seedKey();
		await patch(license.id, { status: "REVOKED" });

		const result = await reissue(license.id);

		expect(result).toEqual({
			ok: false,
			status: 409,
			code: "LICENSE_KEY_REVOKED_IMMUTABLE",
		});
		const keys = await kit.internalAdapter.findLicenseKeysByGrant(
			license.benefit_grant_id,
		);
		expect(keys).toHaveLength(1);
	});

	test("refuses to reissue an unknown key", async () => {
		const result = await reissue("lk_01923f3a-7c2e-7000-8000-000000000404");

		expect(result).toMatchObject({
			ok: false,
			status: 404,
			code: "LICENSE_KEY_NOT_FOUND",
		});
	});

	test("20 concurrent reissues leave one live key", async () => {
		const { license } = await seedKey();

		const results = await Promise.all(
			Array.from({ length: 20 }, () => reissue(license.id)),
		);

		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(
			results.filter((result) => !result.ok && result.status === 409),
		).toHaveLength(19);
		const keys = await kit.internalAdapter.findLicenseKeysByGrant(
			license.benefit_grant_id,
		);
		expect(keys).toHaveLength(2);
		expect(keys.filter((key) => key.status === "GRANTED")).toHaveLength(1);
	}, 60_000);
});
