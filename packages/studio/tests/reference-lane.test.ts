import { describe, expect, it } from "vitest";

import { createReferenceLane } from "../src/lanes/reference";
import type {
	ApiVersionList,
	OpenApiDocument,
	ReferenceContext,
	ReferenceGenerator,
	ReferenceLane,
} from "../src/lanes/reference";
import {
	REFERENCE_ERROR_STATUS,
	StudioReferenceError,
} from "../src/lanes/reference/errors";

const REGISTRY: ApiVersionList = {
	versions: ["2026-08-27", "2027-01-15"],
	current: "2027-01-15",
};

const document = (version: string): OpenApiDocument => ({
	openapi: "3.1.0",
	info: {
		title: "Senly API",
		version,
		description: "Payments for Africa.",
		"x-senly-api-version": version,
	},
	servers: [{ url: "http://127.0.0.1:3000/api/senly" }],
	tags: [],
	paths: {},
	webhooks: {},
	components: { schemas: {} },
});

// SAFETY: the recorder generator only checks reference identity on input.ctx and never dereferences its fields.
const context = {} as ReferenceContext;

type Recorded = {
	generator: ReferenceGenerator;
	calls: Array<{ version: string; serverUrl?: string | undefined }>;
};

const recorder = (
	build?: (version: string) => Promise<OpenApiDocument>,
): Recorded => {
	const calls: Recorded["calls"] = [];
	return {
		calls,
		generator: {
			versions: () => REGISTRY,
			build: async (input) => {
				expect(input.ctx).toBe(context);
				calls.push({ version: input.version, serverUrl: input.serverUrl });
				return build === undefined
					? document(input.version)
					: await build(input.version);
			},
		},
	};
};

const lane = (
	generator: ReferenceGenerator,
	options?: { pinnedVersion?: string; serverUrl?: string },
): ReferenceLane =>
	createReferenceLane({
		ctxPromise: Promise.resolve(context),
		options,
		generator,
	});

describe("reference lane", () => {
	it("opens on the version the instance pins, ignoring an unregistered pin", () => {
		const { generator } = recorder();

		expect(lane(generator, { pinnedVersion: "2026-08-27" }).versions()).toEqual(
			{
				versions: REGISTRY.versions,
				current: "2026-08-27",
			},
		);
		expect(
			lane(generator, { pinnedVersion: "1999-01-01" }).versions().current,
		).toBe("2027-01-15");
		expect(lane(generator).versions().current).toBe("2027-01-15");
	});

	it("generates the pinned version when the caller names none", async () => {
		const { generator, calls } = recorder();

		await lane(generator, {
			pinnedVersion: "2026-08-27",
			serverUrl: "https://pay.example/api/senly",
		}).schema();

		expect(calls).toEqual([
			{
				version: "2026-08-27",
				serverUrl: "https://pay.example/api/senly",
			},
		]);
	});

	it("generates once per version, and again after a refresh", async () => {
		const { generator, calls } = recorder();
		const reference = lane(generator);

		const [first, second] = await Promise.all([
			reference.schema("2026-08-27"),
			reference.schema("2026-08-27"),
		]);
		await reference.schema("2027-01-15");

		expect(calls.map((call) => call.version)).toEqual([
			"2026-08-27",
			"2027-01-15",
		]);
		expect(first).toBe(second);

		reference.refresh();
		await reference.schema("2026-08-27");
		expect(calls).toHaveLength(3);
	});

	it("does not cache a failed generation", async () => {
		let attempts = 0;
		const { generator } = recorder(async (version) => {
			attempts += 1;
			if (attempts === 1) throw new Error("boom\nat stack frame");
			return document(version);
		});
		const reference = lane(generator);

		await expect(reference.schema("2026-08-27")).rejects.toMatchObject({
			code: "generation_failed",
			message: "boom",
		});
		await expect(reference.schema("2026-08-27")).resolves.toMatchObject({
			openapi: "3.1.0",
		});
		expect(attempts).toBe(2);
	});

	it("rejects an unregistered version without touching the generator", async () => {
		const { generator, calls } = recorder();

		const failure = await lane(generator)
			.schema("1999-01-01")
			.catch((cause: unknown) => cause);

		expect(failure).toBeInstanceOf(StudioReferenceError);
		expect(failure).toMatchObject({ code: "invalid_version" });
		expect(REFERENCE_ERROR_STATUS.invalid_version).toBe(400);
		expect(calls).toHaveLength(0);
	});

	it("reports a context that never booted as no_reference", async () => {
		const { generator, calls } = recorder();
		const broken = createReferenceLane({
			ctxPromise: Promise.reject(new Error("database url missing")),
			generator,
		});

		await expect(broken.schema("2026-08-27")).rejects.toMatchObject({
			code: "no_reference",
			message: expect.stringContaining("database url missing"),
		});
		expect(calls).toHaveLength(0);
	});
});

describe("reference lane playground token", () => {
	const ISSUED_AT = new Date("2026-11-12T09:00:00.000Z");
	const withSecret = (
		options?: { readOnly?: boolean; playground?: boolean },
		secret: string | null = "whsec_test_playground",
	) =>
		createReferenceLane({
			// SAFETY: reference lane playground() only reads ctx.secret from the resolved ReferenceContext.
			ctxPromise: Promise.resolve({
				secret: secret ?? undefined,
			} as ReferenceContext),
			options,
			now: () => ISSUED_AT,
		});

	it("hands out a bearer token that expires 10 minutes after issue", async () => {
		const access = await withSecret().playground();

		expect(access.authorization).toMatch(/^Bearer sp1\.\d+\.[\w-]+$/);
		expect(access.expiresAt).toBe(ISSUED_AT.getTime() + 10 * 60 * 1000);
	});

	it("withholds the development bearer when a production owner can write", async () => {
		expect(
			await withSecret({ readOnly: false, playground: false }).playground(),
		).toEqual({ authorization: null, expiresAt: null });
	});

	it("never hands out the long-lived tunnel events token", async () => {
		const { tunnelEventsToken } = await import("@senly/core/security");
		const access = await withSecret().playground();

		expect(access.authorization).not.toContain(
			tunnelEventsToken("whsec_test_playground"),
		);
	});

	it("hands out nothing for a read-only instance or one without a secret", async () => {
		expect(await withSecret({ readOnly: true }).playground()).toEqual({
			authorization: null,
			expiresAt: null,
		});
		expect(await withSecret(undefined, null).playground()).toEqual({
			authorization: null,
			expiresAt: null,
		});
	});
});
