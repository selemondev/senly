import { ApiError, EndpointError } from "@senly/errors";
import { BenefitGrantStatus, BenefitType } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	listBenefitGrants,
	retrieveBenefitGrant,
} from "@/core/api/routes/benefit-grants/index";
import type {
	BenefitGrantListResponse,
	BenefitGrantResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)("benefit grant API (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	let seq = 0;

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = {
			options: { version: "2026-08-27" },
			version: "2026-08-27",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: { emit: <T>(value: T) => value },
			requestId: "benefit-grant-api",
			plugins: [],
			pluginEvents: {},
			logger: {
				debug: () => {},
				info: () => {},
				warn: () => {},
				error: () => {},
			},
		} as unknown as PaymentContext;
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	const seedCustomer = async () => {
		seq += 1;
		return kit.internalAdapter.createCustomer({
			email: `grant-api-${Date.now()}-${seq}@example.com`,
			first_name: "Akinyi",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
	};

	const seedBenefit = async (name: string) => {
		seq += 1;
		return kit.internalAdapter.createBenefit({
			type: BenefitType.FEATURE_FLAG,
			name,
			slug: `grant-api-${Date.now()}-${seq}`,
			properties: { flag: `flag-${seq}` },
		});
	};

	const seedGrant = async (
		benefitId: string,
		customerId: string,
		outcome: "GRANTED" | "FAILED" | "REVOKED" | "PENDING",
		error?: string,
	) => {
		const pending = await kit.internalAdapter.createBenefitGrant({
			benefit_id: benefitId,
			customer_id: customerId,
			properties: {},
		});
		if (outcome === "PENDING") return pending;
		const moved = await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
			pending.id,
			[BenefitGrantStatus.PENDING],
			outcome === "FAILED"
				? { status: BenefitGrantStatus.FAILED, error: error ?? "failed" }
				: outcome === "GRANTED"
					? { status: BenefitGrantStatus.GRANTED, granted_at: new Date() }
					: { status: BenefitGrantStatus.REVOKED, revoked_at: new Date() },
		);
		if (!moved) throw new Error("grant did not move");
		return moved;
	};

	const call = async <T>(
		endpoint: unknown,
		input: Record<string, unknown>,
	): Promise<{ status: number; body: T }> => {
		try {
			const response = (await (endpoint as DirectEndpoint)({
				method: "GET",
				context,
				request: new Request("https://merchant.example.com"),
				asResponse: true,
				...input,
			})) as Response;
			return { status: response.status, body: (await response.json()) as T };
		} catch (error) {
			const cause = error instanceof EndpointError ? error.cause : error;
			if (!(cause instanceof ApiError)) throw cause;
			return {
				status: Number(cause.statusCode),
				body: { code: cause.errorCode } as T,
			};
		}
	};

	const list = (query: Record<string, unknown>) =>
		call<BenefitGrantListResponse>(listBenefitGrants(rateLimiters), {
			query: { limit: 10, ...query },
		});

	test("filters the list by benefit, customer, subscription and status", async () => {
		const customerA = await seedCustomer();
		const customerB = await seedCustomer();
		const benefit = await seedBenefit("Filter benefit");
		const other = await seedBenefit("Other benefit");
		const granted = await seedGrant(benefit.id, customerA.id, "GRANTED");
		const failed = await seedGrant(benefit.id, customerB.id, "FAILED", "boom");
		await seedGrant(other.id, customerA.id, "REVOKED");

		const byBenefit = await list({ benefit_id: benefit.id });
		expect(byBenefit.body.data.map((grant) => grant.id).sort()).toEqual(
			[granted.id, failed.id].sort(),
		);

		const byCustomer = await list({
			benefit_id: benefit.id,
			customer_id: customerA.id,
		});
		expect(byCustomer.body.data.map((grant) => grant.id)).toEqual([granted.id]);

		const byStatus = await list({ benefit_id: benefit.id, status: "FAILED" });
		expect(byStatus.body.data.map((grant) => grant.id)).toEqual([failed.id]);

		const revoked = await list({
			customer_id: customerA.id,
			status: "REVOKED",
		});
		expect(revoked.body.data).toHaveLength(1);
		expect(revoked.body.data[0]?.revoked_at).not.toBeNull();

		const none = await list({
			subscription_id: "sub_01923f3a-7c2e-7000-8000-000000000404",
		});
		expect(none.body.data).toEqual([]);
	});

	test("pages through results newest first", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit("Paging benefit");
		const ids: string[] = [];
		for (let index = 0; index < 5; index += 1) {
			const customerN = index === 0 ? customer : await seedCustomer();
			ids.push((await seedGrant(benefit.id, customerN.id, "GRANTED")).id);
		}

		const first = await list({ benefit_id: benefit.id, limit: 2 });
		expect(first.body.has_more).toBe(true);
		expect(first.body.data.map((grant) => grant.id)).toEqual([ids[4], ids[3]]);

		const second = await list({
			benefit_id: benefit.id,
			limit: 2,
			starting_after: ids[3],
		});
		expect(second.body.data.map((grant) => grant.id)).toEqual([ids[2], ids[1]]);
		expect(second.body.has_more).toBe(true);

		const last = await list({
			benefit_id: benefit.id,
			limit: 2,
			starting_after: ids[1],
		});
		expect(last.body.data.map((grant) => grant.id)).toEqual([ids[0]]);
		expect(last.body.has_more).toBe(false);
	});

	test("a FAILED grant appears in the list with the reason for its failure", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit("Failure benefit");
		const failed = await seedGrant(
			benefit.id,
			customer.id,
			"FAILED",
			"Discord returned 403: the bot lacks the Manage Roles permission",
		);

		const result = await list({ benefit_id: benefit.id, status: "FAILED" });

		expect(result.body.data).toHaveLength(1);
		expect(result.body.data[0]).toMatchObject({
			id: failed.id,
			status: "FAILED",
			error: "Discord returned 403: the bot lacks the Manage Roles permission",
		});
	});

	test("one grant shows its status, granted_at, revoked_at and error", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit("Retrieve benefit");
		const granted = await seedGrant(benefit.id, customer.id, "GRANTED");

		const result = await call<BenefitGrantResponse>(
			retrieveBenefitGrant(rateLimiters),
			{ params: { id: granted.id } },
		);

		expect(result.status).toBe(200);
		expect(result.body).toMatchObject({
			id: granted.id,
			object: "benefit_grant",
			status: "GRANTED",
			revoked_at: null,
			error: null,
		});
		expect(result.body.granted_at).toEqual(expect.any(Number));
	});

	test("answers 404 BENEFIT_GRANT_NOT_FOUND for an unknown grant", async () => {
		const result = await call(retrieveBenefitGrant(rateLimiters), {
			params: { id: "bgr_01923f3a-7c2e-7000-8000-000000000404" },
		});

		expect(result).toEqual({
			status: 404,
			body: { code: "BENEFIT_GRANT_NOT_FOUND" },
		});
	});
});
