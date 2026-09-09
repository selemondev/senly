/**
 * Unit coverage for the tokenized customer benefit portal (seams 5 + 6):
 * token verification, the entitlement gate on file downloads, the
 * storage-not-configured fail-loud path, and a memoryStorageAdapter-backed
 * put -> portal signed-URL issue. Endpoints are invoked directly with a
 * hand-built context + stubbed internal adapter (no Redis/Postgres), the same
 * way `core/api/index.test.ts` drives an endpoint in isolation.
 */

import { ApiError, EndpointError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	retrieveBenefitPortal,
	retrieveBenefitPortalFileDownload,
} from "@/core/api/routes/benefits-portal/index";
import { signBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import { memoryStorageAdapter } from "@/core/storage/memory-storage-adapter";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

const SECRET = "instance-secret-with-plenty-of-entropy-0123456789";
const CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000001";
const OTHER_CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000099";
const FILE_BENEFIT_ID = "ben_file_0001";
const LICENSE_BENEFIT_ID = "ben_lic_0001";
const GRANT_ID = "bgr_0001";
const FILE_ID = "bfi_0001";
const STORAGE_KEY = "benefits/ben_file_0001/uuid/asset.zip";

// A passthrough rate-limiter stand-in: the real limiters need Redis, but the
// portal handlers do not exercise limiting, so every slot is a no-op middleware.
const passthrough = createPaymentMiddleware(async () => ({}));
const stubRateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type AdapterOverrides = Partial<PaymentContext["internalAdapter"]>;

const buildInternalAdapter = (overrides: AdapterOverrides = {}) =>
	({
		findCustomerById: async (id: string) =>
			id === CUSTOMER_ID
				? { id: CUSTOMER_ID, email: "buyer@example.com" }
				: null,
		findGrantedBenefitGrantsByCustomer: async (id: string) =>
			id === CUSTOMER_ID
				? [
						{
							id: GRANT_ID,
							benefit_id: FILE_BENEFIT_ID,
							customer_id: CUSTOMER_ID,
							status: "GRANTED",
							granted_at: 1_700_000_000,
						},
						{
							id: "bgr_0002",
							benefit_id: LICENSE_BENEFIT_ID,
							customer_id: CUSTOMER_ID,
							status: "GRANTED",
							granted_at: 1_700_000_100,
						},
					]
				: [],
		findBenefitById: async (id: string) => {
			if (id === FILE_BENEFIT_ID)
				return {
					id: FILE_BENEFIT_ID,
					type: "FILE_DOWNLOADS",
					name: "Asset pack",
					description: "Downloadable assets",
				};
			if (id === LICENSE_BENEFIT_ID)
				return {
					id: LICENSE_BENEFIT_ID,
					type: "LICENSE_KEYS",
					name: "Pro license",
					description: null,
				};
			return null;
		},
		findBenefitFilesByBenefit: async (id: string) =>
			id === FILE_BENEFIT_ID
				? [
						{
							id: FILE_ID,
							object: "benefit_file",
							benefit_id: FILE_BENEFIT_ID,
							storage_key: STORAGE_KEY,
							filename: "asset.zip",
							size: 2048,
							content_type: "application/zip",
							checksum: null,
						},
					]
				: [],
		findLicenseKeysByGrant: async (grantId: string) =>
			grantId === "bgr_0002"
				? [
						{
							id: "lk_0001",
							key: "SECRET-RAW-KEY-NEVER-LEAK",
							display_key: "PRO-XXXX-XXXX-1234",
							status: "GRANTED",
							expires_at: 1_800_000_000,
						},
					]
				: [],
		findBenefitFileById: async (id: string) =>
			id === FILE_ID
				? {
						id: FILE_ID,
						object: "benefit_file",
						benefit_id: FILE_BENEFIT_ID,
						storage_key: STORAGE_KEY,
						filename: "asset.zip",
						size: 2048,
						content_type: "application/zip",
						checksum: null,
					}
				: null,
		...overrides,
	}) as unknown as PaymentContext["internalAdapter"];

const buildContext = (opts: {
	storage?: PaymentContext["storage"];
	internalAdapter?: PaymentContext["internalAdapter"];
}) =>
	({
		options: { version: "2026-08-27" },
		secret: SECRET,
		baseURL: "https://merchant.example.com",
		internalAdapter: opts.internalAdapter ?? buildInternalAdapter(),
		storage: opts.storage,
	}) as unknown as PaymentContext;

// Unwrap the ApiError that the endpoint wrapper rethrows inside an EndpointError.
const expectApiError = async (
	fn: () => Promise<unknown>,
): Promise<ApiError> => {
	try {
		await fn();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		return cause as ApiError;
	}
	throw new Error("expected the endpoint to throw");
};

describe("GET /benefits/:token (portal summary)", () => {
	it("returns the customer's granted benefits with files and masked license keys", async () => {
		const token = signBenefitPortalToken(CUSTOMER_ID, SECRET);
		const endpoint = retrieveBenefitPortal(stubRateLimiters);

		const res = (await endpoint({
			params: { token },
			context: buildContext({ storage: memoryStorageAdapter() }),
			body: {},
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		expect(body.object).toBe("benefit_portal");
		expect(body.customer).toEqual({
			id: CUSTOMER_ID,
			email: "buyer@example.com",
		});
		expect(body.benefits).toHaveLength(2);

		const fileBenefit = body.benefits.find(
			(b: any) => b.benefit.type === "FILE_DOWNLOADS",
		);
		expect(fileBenefit.files).toEqual([
			{
				id: FILE_ID,
				filename: "asset.zip",
				size: 2048,
				content_type: "application/zip",
			},
		]);
		// FILE_DOWNLOADS never carries the raw storage key to the customer.
		expect(JSON.stringify(fileBenefit)).not.toContain(STORAGE_KEY);

		const licenseBenefit = body.benefits.find(
			(b: any) => b.benefit.type === "LICENSE_KEYS",
		);
		expect(licenseBenefit.license_keys).toEqual([
			{
				display_key: "PRO-XXXX-XXXX-1234",
				status: "GRANTED",
				expires_at: 1_800_000_000,
			},
		]);
		// The raw license key must NEVER reach the portal.
		expect(JSON.stringify(body)).not.toContain("SECRET-RAW-KEY-NEVER-LEAK");
	});

	it("rejects an invalid/forged token with 404 BENEFIT_PORTAL_NOT_FOUND", async () => {
		const endpoint = retrieveBenefitPortal(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { token: `${CUSTOMER_ID}.deadbeefsignature` },
				context: buildContext({ storage: memoryStorageAdapter() }),
				body: {},
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(404);
		expect(err.errorCode).toBe("BENEFIT_PORTAL_NOT_FOUND");
	});
});

describe("GET /benefits/:token/files/:fileId (entitlement-gated download)", () => {
	it("issues a short-lived signed URL for an entitled file (memory storage put -> URL)", async () => {
		const storage = memoryStorageAdapter();
		await storage.put({
			key: STORAGE_KEY,
			body: Buffer.from("zip-bytes"),
			contentType: "application/zip",
		});

		const token = signBenefitPortalToken(CUSTOMER_ID, SECRET);
		const endpoint = retrieveBenefitPortalFileDownload(stubRateLimiters);

		const res = (await endpoint({
			params: { token, fileId: FILE_ID },
			context: buildContext({ storage }),
			body: {},
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(200);
		const body = (await res.json()) as { url: string };
		expect(body.url.startsWith("memory://")).toBe(true);
		// 5-minute TTL + download filename are threaded through to the adapter.
		expect(body.url).toContain("ttl=300");
		expect(body.url).toContain("filename=asset.zip");
	});

	it("returns 403 when the customer is not entitled to the file's benefit", async () => {
		const storage = memoryStorageAdapter();
		await storage.put({ key: STORAGE_KEY, body: Buffer.from("zip-bytes") });

		// A valid token for a different customer who holds no grants.
		const token = signBenefitPortalToken(OTHER_CUSTOMER_ID, SECRET);
		const endpoint = retrieveBenefitPortalFileDownload(stubRateLimiters);

		const err = await expectApiError(() =>
			endpoint({
				params: { token, fileId: FILE_ID },
				context: buildContext({ storage }),
				body: {},
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(403);
		expect(err.errorCode).toBe("BENEFIT_FILE_FORBIDDEN");
	});

	it("fails loud with 501 when storage is not configured", async () => {
		const token = signBenefitPortalToken(CUSTOMER_ID, SECRET);
		const endpoint = retrieveBenefitPortalFileDownload(stubRateLimiters);

		const err = await expectApiError(() =>
			endpoint({
				params: { token, fileId: FILE_ID },
				context: buildContext({ storage: undefined }),
				body: {},
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(501);
		expect(err.errorCode).toBe("STORAGE_NOT_CONFIGURED");
	});

	it("rejects an invalid token with 404 before any storage work", async () => {
		const endpoint = retrieveBenefitPortalFileDownload(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { token: "not-a-real-token", fileId: FILE_ID },
				context: buildContext({ storage: memoryStorageAdapter() }),
				body: {},
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(404);
		expect(err.errorCode).toBe("BENEFIT_PORTAL_NOT_FOUND");
	});
});
