import { ApiError, EndpointError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	deactivateLicenseKeyActivation,
	listLicenseKeyActivations,
	updateLicenseKey,
	validateLicenseKey,
} from "@/core/api/routes/license-keys/index";
import type { LicenseKeyValidateRequest } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

const KEY_ID = "lk_01923f3a-7c2e-7000-8000-000000000001";
const ACTIVATION_ID = "lka_01923f3a-7c2e-7000-8000-000000000001";
const MISSING_KEY_ID = "lk_01923f3a-7c2e-7000-8000-000000000404";

const passthrough = createPaymentMiddleware(async () => ({}));
const stubRateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
} as unknown as RateLimiters;

type LicenseRow = {
	id: string;
	object: "license_key";
	benefit_grant_id: string;
	customer_id: string;
	key: string;
	display_key: string;
	status: "GRANTED" | "REVOKED" | "DISABLED";
	limit_activations: number | null;
	usage: number;
	limit_usage: number | null;
	validations: number;
	last_validated_at: number | null;
	expires_at: number | null;
	metadata: null;
	created_at: number;
	updated_at: number | null;
};

const makeLicense = (over: Partial<LicenseRow> = {}): LicenseRow => ({
	id: KEY_ID,
	object: "license_key",
	benefit_grant_id: "bgr_0001",
	customer_id: "cus_0001",
	key: "SENLY-RAW-KEY",
	display_key: "SENLY-XXXX-XXXX-1234",
	status: "GRANTED",
	limit_activations: null,
	usage: 0,
	limit_usage: null,
	validations: 0,
	last_validated_at: null,
	expires_at: null,
	metadata: null,
	created_at: 1_700_000_000,
	updated_at: null,
	...over,
});

const buildContext = (
	internalAdapter: Partial<PaymentContext["internalAdapter"]>,
) =>
	({
		options: { version: "2026-11-26" },
		secret: "instance-secret-with-plenty-of-entropy-0123456789",
		baseURL: "https://merchant.example.com",
		internalAdapter: internalAdapter as PaymentContext["internalAdapter"],
		adapter: {
			transaction: <T>(run: (trx: unknown) => Promise<T>) => run({}),
		},
	}) as unknown as PaymentContext;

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

const statefulAdapter = (initial: LicenseRow) => {
	let row = { ...initial };
	const activations: Array<{
		id: string;
		object: "license_key_activation";
		license_key_id: string;
		label: string;
		created_at: number;
	}> = [];

	return {
		_get: () => row,
		_seedActivation: (id: string, label: string) => {
			activations.push({
				id,
				object: "license_key_activation",
				license_key_id: row.id,
				label,
				created_at: 1_700_000_000,
			});
		},
		findLicenseKeyByKey: async (key: string) => (key === row.key ? row : null),
		findCustomerById: async () => null,
		lockLicenseKey: async (id: string) => (id === row.id ? row : null),
		findLicenseKeyById: async (id: string) => (id === row.id ? row : null),
		recordLicenseKeyValidation: async (id: string) => {
			if (id !== row.id) return null;
			row = {
				...row,
				validations: row.validations + 1,
				last_validated_at: 1_700_000_500,
			};
			return row;
		},
		incrementLicenseKeyUsage: async (id: string, amount: number) => {
			if (id !== row.id) return null;
			if (row.limit_usage !== null && row.usage + amount > row.limit_usage)
				return null;
			row = { ...row, usage: row.usage + amount };
			return row;
		},
		findLicenseKeyActivationByLabel: async () => null,
		countLicenseKeyActivations: async () => activations.length,
		createLicenseKeyActivation: async (input: {
			license_key_id: string;
			label: string;
		}) => {
			const activation = {
				id: `lka_${activations.length + 1}`,
				object: "license_key_activation" as const,
				license_key_id: input.license_key_id,
				label: input.label,
				created_at: 1_700_000_000,
			};
			activations.push(activation);
			return activation;
		},
		updateLicenseKeyStatusIfCurrent: async (
			id: string,
			current: string[],
			status: string,
		) => {
			if (id !== row.id || !current.includes(row.status)) return null;
			row = { ...row, status: status as LicenseRow["status"] };
			return row;
		},
		updateLicenseKey: async (
			id: string,
			input: {
				limit_activations?: number | null;
				limit_usage?: number | null;
				expires_at?: number | null;
			},
		) => {
			if (id !== row.id) return null;
			row = {
				...row,
				...(input.limit_activations !== undefined && {
					limit_activations: input.limit_activations,
				}),
				...(input.limit_usage !== undefined && {
					limit_usage: input.limit_usage,
				}),
				...(input.expires_at !== undefined && { expires_at: input.expires_at }),
			};
			return row;
		},
		listLicenseKeyActivations: async (id: string) => ({
			object: "list" as const,
			data: id === row.id ? [...activations] : [],
			has_more: false,
		}),
		deleteLicenseKeyActivation: async (keyId: string, activationId: string) => {
			const idx = activations.findIndex(
				(a) => a.id === activationId && a.license_key_id === keyId,
			);
			if (idx === -1) return false;
			activations.splice(idx, 1);
			return true;
		},
		bumpCustomerStateVersion: async () => 1,
		createEvent: (async (input: Record<string, unknown>) => ({
			id: "evt_0001",
			...input,
		})) as unknown as PaymentContext["internalAdapter"]["createEvent"],
	};
};

describe("PATCH /license_keys/:id (management)", () => {
	it("disables, then enables, then revokes a key", async () => {
		const adapter = statefulAdapter(makeLicense());
		const endpoint = updateLicenseKey(stubRateLimiters);
		const ctx = buildContext(adapter);

		const disabled = (await endpoint({
			params: { id: KEY_ID },
			body: { status: "DISABLED" },
			context: ctx,
			asResponse: true,
		})) as Response;
		expect(disabled.status).toBe(200);
		expect(((await disabled.json()) as any).status).toBe("DISABLED");

		const enabled = (await endpoint({
			params: { id: KEY_ID },
			body: { status: "GRANTED" },
			context: ctx,
			asResponse: true,
		})) as Response;
		expect(((await enabled.json()) as any).status).toBe("GRANTED");

		const revoked = (await endpoint({
			params: { id: KEY_ID },
			body: { status: "REVOKED" },
			context: ctx,
			asResponse: true,
		})) as Response;
		expect(((await revoked.json()) as any).status).toBe("REVOKED");
	});

	it("rejects any modification of a revoked key with 409", async () => {
		const adapter = statefulAdapter(makeLicense({ status: "REVOKED" }));
		const endpoint = updateLicenseKey(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { id: KEY_ID },
				body: { limit_usage: 50 },
				context: buildContext(adapter),
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(409);
		expect(err.errorCode).toBe("LICENSE_KEY_REVOKED_IMMUTABLE");
	});

	it("treats a status equal to the current status as a no-op (returns 200)", async () => {
		const adapter = statefulAdapter(makeLicense({ status: "GRANTED" }));
		const endpoint = updateLicenseKey(stubRateLimiters);
		const res = (await endpoint({
			params: { id: KEY_ID },
			body: { status: "GRANTED" },
			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		expect(res.status).toBe(200);
		expect(((await res.json()) as any).status).toBe("GRANTED");
	});

	it("updates limits and expiry", async () => {
		const adapter = statefulAdapter(makeLicense());
		const endpoint = updateLicenseKey(stubRateLimiters);
		const res = (await endpoint({
			params: { id: KEY_ID },
			body: {
				limit_usage: 500,
				limit_activations: 3,
				expires_at: 2_000_000_000,
			},
			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		const body = (await res.json()) as any;
		expect(body.limit_usage).toBe(500);
		expect(body.limit_activations).toBe(3);
		expect(body.expires_at).toBe(2_000_000_000);
	});

	it("returns 404 for a missing key", async () => {
		const adapter = statefulAdapter(makeLicense());
		const endpoint = updateLicenseKey(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { id: MISSING_KEY_ID },
				body: { limit_usage: 10 },
				context: buildContext(adapter),
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(404);
		expect(err.errorCode).toBe("LICENSE_KEY_NOT_FOUND");
	});
});

describe("POST /license_keys/validate (usage enforcement)", () => {
	it("increments usage within the limit and returns valid=true", async () => {
		const adapter = statefulAdapter(makeLicense({ limit_usage: 10, usage: 2 }));
		const endpoint = validateLicenseKey(stubRateLimiters);
		const res = (await endpoint({
			params: {},
			body: { key: "SENLY-RAW-KEY", increment_usage: 3 },
			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		const body = (await res.json()) as any;
		expect(body.valid).toBe(true);
		expect(body.code).toBe("VALID");
		expect(body.license_key.usage).toBe(5);
		expect(body.license_key.limit_usage).toBe(10);
		expect(adapter._get().usage).toBe(5);
	});

	it("returns USAGE_LIMIT (no bump) when the increment exceeds the limit", async () => {
		const adapter = statefulAdapter(makeLicense({ limit_usage: 10, usage: 8 }));
		const endpoint = validateLicenseKey(stubRateLimiters);
		const res = (await endpoint({
			params: {},
			body: { key: "SENLY-RAW-KEY", increment_usage: 5 },
			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		expect(body.valid).toBe(false);
		expect(body.code).toBe("LICENSE_KEY_USAGE_LIMIT");
		expect(adapter._get().usage).toBe(8);
	});

	it("returns USAGE_LIMIT when the increment is refused", async () => {
		const adapter = {
			...statefulAdapter(makeLicense({ limit_usage: 10, usage: 5 })),
			incrementLicenseKeyUsage: async () => null,
		};
		const endpoint = validateLicenseKey(stubRateLimiters);
		const res = (await endpoint({
			params: {},
			body: { key: "SENLY-RAW-KEY", increment_usage: 1 },
			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		const body = (await res.json()) as any;
		expect(body.valid).toBe(false);
		expect(body.code).toBe("LICENSE_KEY_USAGE_LIMIT");
	});

	it("does not touch usage when increment_usage is 0 (default)", async () => {
		const adapter = statefulAdapter(makeLicense({ limit_usage: 10, usage: 4 }));
		const endpoint = validateLicenseKey(stubRateLimiters);
		const res = (await endpoint({
			params: {},
			body: { key: "SENLY-RAW-KEY", increment_usage: 0 },
			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		const body = (await res.json()) as any;
		expect(body.valid).toBe(true);
		expect(body.license_key.usage).toBe(4);
		expect(adapter._get().usage).toBe(4);
	});

	it("checks a key already over its limit even when increment_usage is left out", async () => {
		const adapter = statefulAdapter(
			makeLicense({ limit_usage: 10, usage: 12 }),
		);
		const res = (await validateLicenseKey(stubRateLimiters)({
			params: {},
			// SAFETY: the schema defaults increment_usage; the endpoint types the parsed body.
			body: { key: "SENLY-RAW-KEY" } as LicenseKeyValidateRequest,
			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		await expect(res.json()).resolves.toMatchObject({
			valid: false,
			code: "LICENSE_KEY_USAGE_LIMIT",
		});
		expect(adapter._get().usage).toBe(12);
	});
});

describe("license-key activations endpoints", () => {
	it("lists a key's activations", async () => {
		const adapter = statefulAdapter(makeLicense());
		adapter._seedActivation(ACTIVATION_ID, "machine-1");
		const endpoint = listLicenseKeyActivations(stubRateLimiters);
		const res = (await endpoint({
			params: { id: KEY_ID },
			query: { limit: 10 },
			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		const body = (await res.json()) as any;
		expect(body.object).toBe("list");
		expect(body.data).toHaveLength(1);
		expect(body.data[0].label).toBe("machine-1");
	});

	it("404s the activation list for a missing key", async () => {
		const adapter = statefulAdapter(makeLicense());
		const endpoint = listLicenseKeyActivations(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: { id: MISSING_KEY_ID },
				query: { limit: 10 },
				context: buildContext(adapter),
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(404);
	});

	it("deactivates an activation and frees a slot", async () => {
		const adapter = statefulAdapter(makeLicense({ limit_activations: 1 }));
		adapter._seedActivation(ACTIVATION_ID, "machine-1");
		expect(await adapter.countLicenseKeyActivations()).toBe(1);

		const endpoint = deactivateLicenseKeyActivation(stubRateLimiters);
		const res = (await endpoint({
			params: { id: KEY_ID, activationId: ACTIVATION_ID },

			context: buildContext(adapter),
			asResponse: true,
		})) as Response;
		const body = (await res.json()) as any;
		expect(body.deleted).toBe(true);
		expect(await adapter.countLicenseKeyActivations()).toBe(0);
	});

	it("404s deactivation of an activation that does not belong to the key", async () => {
		const adapter = statefulAdapter(makeLicense());
		const endpoint = deactivateLicenseKeyActivation(stubRateLimiters);
		const err = await expectApiError(() =>
			endpoint({
				params: {
					id: KEY_ID,
					activationId: "lka_01923f3a-7c2e-7000-8000-000000000404",
				},

				context: buildContext(adapter),
				asResponse: true,
			}),
		);
		expect(err.statusCode).toBe(404);
		expect(err.errorCode).toBe("LICENSE_KEY_ACTIVATION_NOT_FOUND");
	});
});
