/**
 * Unit coverage for the merchant FILE_DOWNLOADS file API: the
 * storage-not-configured fail-loud path, the FILE_DOWNLOADS type guard, and a
 * memoryStorageAdapter-backed multipart upload that lands both a stored object
 * and a benefit_files row. Endpoints are invoked directly with a hand-built
 * context (no Redis/Postgres), mirroring `core/api/index.test.ts`.
 */

import { ApiError, EndpointError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { uploadBenefitFile } from "@/core/api/routes/benefits/files";
import { memoryStorageAdapter } from "@/core/storage/memory-storage-adapter";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

const FILE_BENEFIT_ID = "ben_file_0001";
const OTHER_BENEFIT_ID = "ben_custom_0001";

const passthrough = createPaymentMiddleware(async () => ({}));
const stubRateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const buildInternalAdapter = (created: unknown[]) =>
	({
		findBenefitById: async (id: string) => {
			if (id === FILE_BENEFIT_ID)
				return {
					id,
					type: "FILE_DOWNLOADS",
					name: "Assets",
					description: null,
				};
			if (id === OTHER_BENEFIT_ID)
				return { id, type: "CUSTOM", name: "Note", description: null };
			return null;
		},
		createBenefitFile: async (input: Record<string, unknown>) => {
			const row = { id: "bfi_0001", object: "benefit_file", ...input };
			created.push(row);
			return row;
		},
	}) as unknown as PaymentContext["internalAdapter"];

const buildContext = (opts: {
	storage?: PaymentContext["storage"];
	created?: unknown[];
}) =>
	({
		options: { version: "2026-08-27" },
		secret: "s",
		baseURL: "https://merchant.example.com",
		internalAdapter: buildInternalAdapter(opts.created ?? []),
		storage: opts.storage,
		logger: { logWarning() {} },
	}) as unknown as PaymentContext;

const multipartRequest = (
	filename: string,
	bytes: string,
	contentType = "application/zip",
): Request => {
	const form = new FormData();
	form.set("file", new File([bytes], filename, { type: contentType }));
	return new Request("https://merchant.example.com/api/billing/benefits", {
		method: "POST",
		// Real multipart clients send Content-Length for a buffered body; the
		// handler requires it (chunked-without-length uploads are rejected to keep
		// memory bounded). A representative value is enough here.
		headers: { "content-length": String(bytes.length + 256) },
		body: form,
	});
};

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

describe("POST /benefits/:id/files (merchant upload)", () => {
	it("fails loud with 501 when storage is not configured", async () => {
		const endpoint = uploadBenefitFile(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { id: FILE_BENEFIT_ID },
				request: multipartRequest("asset.zip", "zip-bytes"),
				context: buildContext({ storage: undefined }),
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(501);
		expect(err.errorCode).toBe("STORAGE_NOT_CONFIGURED");
	});

	it("rejects a non-FILE_DOWNLOADS benefit with 400", async () => {
		const endpoint = uploadBenefitFile(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { id: OTHER_BENEFIT_ID },
				request: multipartRequest("asset.zip", "zip-bytes"),
				context: buildContext({ storage: memoryStorageAdapter() }),
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(400);
		expect(err.errorCode).toBe("BENEFIT_NOT_FILE_DOWNLOADS");
	});

	it("stores the object and records a benefit_files row", async () => {
		const storage = memoryStorageAdapter();
		const created: unknown[] = [];
		const endpoint = uploadBenefitFile(stubRateLimiters);

		const res = (await endpoint({
			params: { id: FILE_BENEFIT_ID },
			request: multipartRequest("asset.zip", "zip-bytes-here"),
			context: buildContext({ storage, created }),
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(201);
		const body = (await res.json()) as any;
		expect(body.object).toBe("benefit_file");
		expect(body.benefit_id).toBe(FILE_BENEFIT_ID);
		expect(body.filename).toBe("asset.zip");
		expect(body.size).toBe(Buffer.byteLength("zip-bytes-here"));
		expect(body.content_type).toBe("application/zip");

		// The bytes landed in storage under a namespaced, uuid-bearing key.
		expect(storage.size()).toBe(1);
		expect(body.storage_key.startsWith(`benefits/${FILE_BENEFIT_ID}/`)).toBe(
			true,
		);
		expect(body.storage_key.endsWith("/asset.zip")).toBe(true);
		expect(storage.read(body.storage_key)?.toString()).toBe("zip-bytes-here");
		expect(created).toHaveLength(1);
	});

	it("requires a Content-Length header (411) so an unbounded upload can't OOM at parse time", async () => {
		const form = new FormData();
		form.set("file", new File(["x"], "a.zip", { type: "application/zip" }));
		const noLengthRequest = new Request(
			"https://merchant.example.com/api/billing/benefits",
			{ method: "POST", body: form }, // deliberately no content-length header
		);
		const endpoint = uploadBenefitFile(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { id: FILE_BENEFIT_ID },
				request: noLengthRequest,
				context: buildContext({ storage: memoryStorageAdapter() }),
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(411);
		expect(err.errorCode).toBe("CONTENT_LENGTH_REQUIRED");
	});

	it("preserves the original filename for display but sanitizes the storage key", async () => {
		const storage = memoryStorageAdapter();
		const endpoint = uploadBenefitFile(stubRateLimiters);
		const res = (await endpoint({
			params: { id: FILE_BENEFIT_ID },
			request: multipartRequest(
				"Q3 Report (final).pdf",
				"pdf",
				"application/pdf",
			),
			context: buildContext({ storage }),
			asResponse: true,
		})) as Response;

		const body = (await res.json()) as any;
		// Display name is the original, untouched.
		expect(body.filename).toBe("Q3 Report (final).pdf");
		// Storage key segment is sanitized (no spaces/parens) — never injects path.
		expect(body.storage_key.endsWith("/Q3_Report__final_.pdf")).toBe(true);
		expect(body.storage_key).not.toContain(" ");
	});
});
