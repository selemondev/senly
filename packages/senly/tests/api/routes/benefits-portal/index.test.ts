import { ApiError, EndpointError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	retrieveBenefitPortal,
	retrieveBenefitPortalFileDownload,
} from "@/core/api/routes/benefits-portal/index";
import { signBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import type { PortalSessionKind } from "@/core/db/utils";
import type { BenefitPortalSessionResponse } from "@/core/schemas";
import { memoryStorageAdapter } from "@/core/storage/memory-storage-adapter";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { type Fake, partialFake } from "@/test-support/partial-fake";

const SECRET = "instance-secret-with-plenty-of-entropy-0123456789";
const CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000001";
const OTHER_CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000099";
const FILE_BENEFIT_ID = "ben_file_0001";
const LICENSE_BENEFIT_ID = "ben_lic_0001";
const SESSION_ID = "bps_01923f3a-7c2e-7000-8000-000000000001";
const OTHER_SESSION_ID = "bps_01923f3a-7c2e-7000-8000-000000000002";
const EXPIRES_AT = 4_102_444_800;
const GRANT_ID = "bgr_0001";
const FILE_ID = "bfi_01923f3a-7c2e-7000-8000-000000000001";
const STORAGE_KEY = "benefits/ben_file_0001/uuid/asset.zip";

const passthrough = createPaymentMiddleware(async () => ({}));
const stubRateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

interface BenefitPortalBody {
	object: string;
	customer: { id: string; email: string };
	benefits: Array<{
		benefit: { type: string };
		files?: Array<{
			id: string;
			filename: string;
			size: number;
			content_type: string;
		}>;
		license_keys?: Array<{
			display_key: string;
			status: string;
			expires_at: number;
		}>;
	}>;
}

type AdapterOverrides = Omit<
	Fake<PaymentContext["internalAdapter"]>,
	"findPortalSessionById"
> & {
	findPortalSessionById?: (
		kind: PortalSessionKind,
		id: string,
	) => Promise<BenefitPortalSessionResponse | null>;
};

const tokenFor = (sessionId: string, expiresAt = EXPIRES_AT) =>
	signBenefitPortalToken({ sessionId, expiresAt }, SECRET);

const buildInternalAdapter = (overrides: AdapterOverrides = {}) =>
	partialFake<PaymentContext["internalAdapter"]>({
		findPortalSessionById: async (_kind: string, id: string) => {
			const customerId =
				id === SESSION_ID
					? CUSTOMER_ID
					: id === OTHER_SESSION_ID
						? OTHER_CUSTOMER_ID
						: null;
			return customerId
				? {
						id,
						customer_id: customerId,
						expires_at: EXPIRES_AT,
						revoked_at: null,
					}
				: null;
		},
		findCustomerById: async (id: string) =>
			id === CUSTOMER_ID || id === OTHER_CUSTOMER_ID
				? { id, email: "buyer@example.com", deleted_at: null }
				: null,
		findGrantedBenefitGrantsByCustomer: async (id: string) =>
			id === CUSTOMER_ID
				? [
						{
							id: GRANT_ID,
							benefit_id: FILE_BENEFIT_ID,
							customer_id: CUSTOMER_ID,
							status: "GRANTED" as const,
							granted_at: 1_700_000_000,
						},
						{
							id: "bgr_0002",
							benefit_id: LICENSE_BENEFIT_ID,
							customer_id: CUSTOMER_ID,
							status: "GRANTED" as const,
							granted_at: 1_700_000_100,
						},
					]
				: [],
		findBenefitsByIds: async (ids: string[]) =>
			[
				{
					id: FILE_BENEFIT_ID,
					type: "FILE_DOWNLOADS" as const,
					name: "Asset pack",
					description: "Downloadable assets",
				},
				{
					id: LICENSE_BENEFIT_ID,
					type: "LICENSE_KEYS" as const,
					name: "Pro license",
					description: null,
				},
			].filter((benefit) => ids.includes(benefit.id)),
		findBenefitFilesByBenefits: async (ids: string[]) =>
			ids.includes(FILE_BENEFIT_ID)
				? [
						{
							id: FILE_ID,
							object: "benefit_file" as const,
							benefit_id: FILE_BENEFIT_ID,
							storage_key: STORAGE_KEY,
							filename: "asset.zip",
							size: 2048,
							content_type: "application/zip",
							checksum: null,
						},
					]
				: [],
		findLicenseKeysByGrants: async (grantIds: string[]) =>
			grantIds.includes("bgr_0002")
				? [
						{
							id: "lk_0001",
							benefit_grant_id: "bgr_0002",
							key: "SECRET-RAW-KEY-NEVER-LEAK",
							display_key: "PRO-XXXX-XXXX-1234",
							status: "GRANTED" as const,
							expires_at: 1_800_000_000,
						},
					]
				: [],
		findBenefitFulfillmentsByGrants: async () => [],
		findBenefitOauthLinkProviders: async () => [],
		findBenefitFileById: async (id: string) =>
			id === FILE_ID
				? {
						id: FILE_ID,
						object: "benefit_file" as const,
						benefit_id: FILE_BENEFIT_ID,
						storage_key: STORAGE_KEY,
						filename: "asset.zip",
						size: 2048,
						content_type: "application/zip",
						checksum: null,
					}
				: null,
		...overrides,
	});

const buildContext = (opts: {
	storage?: PaymentContext["storage"];
	internalAdapter?: PaymentContext["internalAdapter"];
}) =>
	partialFake<PaymentContext>({
		options: partialFake<PaymentContext["options"]>({ version: "2026-11-26" }),
		secret: SECRET,
		baseURL: "https://merchant.example.com",
		internalAdapter: opts.internalAdapter ?? buildInternalAdapter(),
		storage: opts.storage,
	});

const expectApiError = async <T>(fn: () => Promise<T>): Promise<ApiError> => {
	try {
		await fn();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) {
			throw new Error(`expected ApiError, got ${String(cause)}`);
		}
		return cause;
	}
	throw new Error("expected the endpoint to throw");
};

describe("GET /benefits/:token (portal summary)", () => {
	it("returns the customer's granted benefits with files and masked license keys", async () => {
		const token = tokenFor(SESSION_ID);
		const endpoint = retrieveBenefitPortal(stubRateLimiters);

		// SAFETY: calling a route endpoint with asResponse: true resolves to a Response.
		const res = (await endpoint({
			params: { token },
			context: buildContext({ storage: memoryStorageAdapter() }),
			body: {},
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(200);
		// SAFETY: GET /benefits/:token returns the benefit portal summary JSON body.
		const body = (await res.json()) as BenefitPortalBody;
		expect(body.object).toBe("benefit_portal");
		expect(body.customer).toEqual({
			id: CUSTOMER_ID,
			email: "buyer@example.com",
		});
		expect(body.benefits).toHaveLength(2);

		const fileBenefit = body.benefits.find(
			(b) => b.benefit.type === "FILE_DOWNLOADS",
		);
		expect(fileBenefit?.files).toEqual([
			{
				id: FILE_ID,
				filename: "asset.zip",
				size: 2048,
				content_type: "application/zip",
			},
		]);
		expect(JSON.stringify(fileBenefit)).not.toContain(STORAGE_KEY);

		const licenseBenefit = body.benefits.find(
			(b) => b.benefit.type === "LICENSE_KEYS",
		);
		expect(licenseBenefit?.license_keys).toEqual([
			{
				display_key: "PRO-XXXX-XXXX-1234",
				status: "GRANTED",
				expires_at: 1_800_000_000,
			},
		]);
		expect(JSON.stringify(body)).not.toContain("SECRET-RAW-KEY-NEVER-LEAK");
	});

	it("rejects an expired token with 401 BENEFIT_PORTAL_SESSION_EXPIRED", async () => {
		const endpoint = retrieveBenefitPortal(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { token: tokenFor(SESSION_ID, 1_000_000_000) },
				context: buildContext({ storage: memoryStorageAdapter() }),
				body: {},
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(401);
		expect(err.errorCode).toBe("BENEFIT_PORTAL_SESSION_EXPIRED");
	});

	it("rejects a token whose session was revoked with 404 BENEFIT_PORTAL_NOT_FOUND", async () => {
		const endpoint = retrieveBenefitPortal(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { token: tokenFor(SESSION_ID) },
				context: buildContext({
					storage: memoryStorageAdapter(),
					internalAdapter: buildInternalAdapter({
						findPortalSessionById: async (_kind: string, id: string) => ({
							id,
							object: "benefit_portal_session" as const,
							customer_id: CUSTOMER_ID,
							expires_at: EXPIRES_AT,
							revoked_at: 1_700_000_000,
							created_at: 1_690_000_000,
						}),
					}),
				}),
				body: {},
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(404);
		expect(err.errorCode).toBe("BENEFIT_PORTAL_NOT_FOUND");
	});

	it("rejects a token signed for a session that does not exist with 404", async () => {
		const endpoint = retrieveBenefitPortal(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: {
					token: tokenFor("bps_01923f3a-7c2e-7000-8000-0000000000ff"),
				},
				context: buildContext({ storage: memoryStorageAdapter() }),
				body: {},
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(404);
		expect(err.errorCode).toBe("BENEFIT_PORTAL_NOT_FOUND");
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

		const token = tokenFor(SESSION_ID);
		const endpoint = retrieveBenefitPortalFileDownload(stubRateLimiters);

		// SAFETY: calling a route endpoint with asResponse: true resolves to a Response.
		const res = (await endpoint({
			params: { token, fileId: FILE_ID },
			context: buildContext({ storage }),
			body: {},
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(200);
		// SAFETY: GET /benefits/:token/files/:fileId returns { url: string }.
		const body = (await res.json()) as { url: string };
		expect(body.url.startsWith("memory://")).toBe(true);
		expect(body.url).toContain("ttl=300");
		expect(body.url).toContain("filename=asset.zip");
	});

	it("returns 403 when the customer is not entitled to the file's benefit", async () => {
		const storage = memoryStorageAdapter();
		await storage.put({ key: STORAGE_KEY, body: Buffer.from("zip-bytes") });

		const token = tokenFor(OTHER_SESSION_ID);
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
		const token = tokenFor(SESSION_ID);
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
