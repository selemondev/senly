import { ApiError, EndpointError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	deleteBenefitFile,
	uploadBenefitFile,
} from "@/core/api/routes/benefits/files";
import { memoryStorageAdapter } from "@/core/storage/memory-storage-adapter";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

const FILE_BENEFIT_ID = "ben_01923f3a-7c2e-7000-8000-000000000001";
const OTHER_BENEFIT_ID = "ben_01923f3a-7c2e-7000-8000-000000000002";

const passthrough = createPaymentMiddleware(async () => ({}));
const stubRateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type RecordedEvent = {
	type: string;
	object_type?: string;
	object_id?: string;
	data: { benefit: { id: string } };
};

const STORED_FILE = {
	id: "bfi_01923f3a-7c2e-7000-8000-000000000001",
	object: "benefit_file",
	benefit_id: FILE_BENEFIT_ID,
	storage_key: `benefits/${FILE_BENEFIT_ID}/k/asset.zip`,
	filename: "asset.zip",
	size: 3,
	content_type: "application/zip",
};

const buildInternalAdapter = (
	created: unknown[],
	events: RecordedEvent[],
	files: Map<string, typeof STORED_FILE>,
) =>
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
		findBenefitFileById: async (id: string) => files.get(id) ?? null,
		deleteBenefitFile: async (id: string) => files.delete(id),
		createEvent: async (input: RecordedEvent & { api_version: string }) => {
			events.push(input);
			return { id: `evt_${events.length}`, ...input };
		},
		createAuditLog: async () => ({}),
	}) as unknown as PaymentContext["internalAdapter"];

const buildContext = (opts: {
	storage?: PaymentContext["storage"];
	created?: unknown[];
	events?: RecordedEvent[];
	files?: Map<string, typeof STORED_FILE>;
}) => {
	const adapter = {
		transaction: async (fn: (trx: unknown) => Promise<unknown>) => fn(adapter),
	};
	return {
		options: { version: "2026-08-27" },
		version: "2026-08-27",
		secret: "s",
		baseURL: "https://merchant.example.com",
		adapter,
		internalAdapter: buildInternalAdapter(
			opts.created ?? [],
			opts.events ?? [],
			opts.files ?? new Map(),
		),
		runtimeEvents: { emit: <T>(value: T) => value },
		storage: opts.storage,
		logger: { logWarning() {} },
	} as unknown as PaymentContext;
};

const multipartRequest = (
	filename: string,
	bytes: string,
	contentType = "application/zip",
): Request => {
	const form = new FormData();
	form.set("file", new File([bytes], filename, { type: contentType }));
	return new Request("https://merchant.example.com/api/billing/benefits", {
		method: "POST",
		// The handler rejects uploads without Content-Length to keep memory bounded.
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
			{ method: "POST", body: form },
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
		expect(body.filename).toBe("Q3 Report (final).pdf");
		expect(body.storage_key.endsWith("/Q3_Report__final_.pdf")).toBe(true);
		expect(body.storage_key).not.toContain(" ");
	});
});

describe("benefit file events", () => {
	it("an upload writes one benefit.updated event for the benefit", async () => {
		const events: RecordedEvent[] = [];
		const endpoint = uploadBenefitFile(stubRateLimiters);

		const res = (await endpoint({
			params: { id: FILE_BENEFIT_ID },
			request: multipartRequest("asset.zip", "zip"),
			context: buildContext({ storage: memoryStorageAdapter(), events }),
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(201);
		expect(events).toHaveLength(1);
		expect(events[0]?.type).toBe("benefit.updated");
		expect(events[0]?.object_type).toBe("benefit");
		expect(events[0]?.object_id).toBe(FILE_BENEFIT_ID);
		expect(events[0]?.data.benefit.id).toBe(FILE_BENEFIT_ID);
	});

	it("a rejected upload writes no event", async () => {
		const events: RecordedEvent[] = [];
		const endpoint = uploadBenefitFile(stubRateLimiters);
		await expectApiError(() =>
			endpoint({
				params: { id: OTHER_BENEFIT_ID },
				request: multipartRequest("asset.zip", "zip"),
				context: buildContext({ storage: memoryStorageAdapter(), events }),
				asResponse: true,
			}),
		);
		expect(events).toHaveLength(0);
	});

	it("a delete removes the object and row and writes one benefit.updated event", async () => {
		const storage = memoryStorageAdapter();
		await storage.put({
			key: STORED_FILE.storage_key,
			body: new Uint8Array([1, 2, 3]),
		});
		const files = new Map([[STORED_FILE.id, STORED_FILE]]);
		const events: RecordedEvent[] = [];
		const endpoint = deleteBenefitFile(stubRateLimiters);

		const res = (await endpoint({
			params: { id: FILE_BENEFIT_ID, fileId: STORED_FILE.id },
			context: buildContext({ storage, events, files }),
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(200);
		expect(storage.size()).toBe(0);
		expect(files.size).toBe(0);
		expect(events).toHaveLength(1);
		expect(events[0]?.type).toBe("benefit.updated");
		expect(events[0]?.object_id).toBe(FILE_BENEFIT_ID);
		expect(events[0]?.data.benefit.id).toBe(FILE_BENEFIT_ID);
	});

	it("a delete whose row is already gone writes no event", async () => {
		const events: RecordedEvent[] = [];
		const files = new Map([[STORED_FILE.id, STORED_FILE]]);
		const context = buildContext({
			storage: memoryStorageAdapter(),
			events,
			files,
		});
		const internalAdapter = context.internalAdapter as unknown as {
			deleteBenefitFile: (id: string) => Promise<boolean>;
		};
		internalAdapter.deleteBenefitFile = async () => false;

		const res = (await deleteBenefitFile(stubRateLimiters)({
			params: { id: FILE_BENEFIT_ID, fileId: STORED_FILE.id },
			context,
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(200);
		expect(events).toHaveLength(0);
	});
});
