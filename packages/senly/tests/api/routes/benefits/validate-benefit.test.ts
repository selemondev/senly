import { ApiError, EndpointError } from "@senly/errors";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createBenefit, updateBenefit } from "@/core/api/routes/benefits";
import type { ResolvedSenlyPlugin } from "@/core/plugins";
import { github } from "@/core/plugins/github";
import type { PaymentContext } from "@/core/types/context";
import type { DBTransactionAdapter } from "@/core/types/db/adapter";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createStagedTransaction } from "@/test-support/staged-transaction";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const createBenefitEndpoint = (): DirectEndpoint => {
	// SAFETY: better-call endpoints are callable directly with an input object.
	return createBenefit(rateLimiters) as DirectEndpoint;
};

const updateBenefitEndpoint = (): DirectEndpoint => {
	// SAFETY: better-call endpoints are callable directly with an input object.
	return updateBenefit(rateLimiters) as DirectEndpoint;
};

const BENEFIT_ID = "ben_01923f3a-7c2e-7000-8000-000000000001";
const personalRepository = {
	name: "dotfiles",
	private: true,
	owner: { login: "ada", type: "User" },
	permissions: { admin: true },
};

const stubGithubApi = () => {
	const paths: string[] = [];
	vi.stubGlobal("fetch", async (url: string) => {
		const path = new URL(url).pathname;
		paths.push(path);
		return path === "/repos/ada/dotfiles"
			? new Response(JSON.stringify(personalRepository), { status: 200 })
			: new Response(JSON.stringify({ message: "Not Found" }), {
					status: 404,
				});
	});
	return paths;
};

const githubPlugin = (): ResolvedSenlyPlugin =>
	partialFake<ResolvedSenlyPlugin>({
		id: "github",
		namespace: "github",
		plugin: github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
		}),
		pluginContext: {},
	});

const buildContext = (plugins: ResolvedSenlyPlugin[]) => {
	const writes: string[] = [];
	const tx = createStagedTransaction();
	const stored = {
		id: BENEFIT_ID,
		object: "benefit" as const,
		type: "GITHUB_REPOSITORY" as const,
		name: "Private repo",
		slug: "private-repo",
		properties: { owner: "acme", repository: "widgets" },
	};
	const context = partialFake<PaymentContext & { requestId: string }>({
		options: { version: "2026-11-26" },
		version: "2026-11-26",
		appName: "test",
		baseURL: "https://merchant.example.com",
		tunnelURL: "",
		adapter: {
			transaction: (callback) =>
				tx.adapter.transaction(() =>
					callback(partialFake<DBTransactionAdapter>({})),
				),
		},
		internalAdapter: {
			createBenefit: async (input) => {
				writes.push("createBenefit");
				return { ...stored, ...input };
			},
			findBenefitById: async () => stored,
			updateBenefit: async (_id, input) => {
				writes.push("updateBenefit");
				return { ...stored, ...input };
			},
			createEvent: async (input) => ({
				id: "evt_0001",
				...input,
			}),
			createAuditLog: async () => ({}),
		},
		runtimeEvents: { emit: <T>(value: T) => value },
		requestId: "validate-benefit-test",
		plugins,
		pluginEvents: {},
		logger: {
			info: () => {},
			warn: () => {},
			error: () => {},
		},
	});
	return { context, writes };
};

const rejection = async <T>(promise: Promise<T>): Promise<Error> => {
	try {
		await promise;
	} catch (thrown) {
		const cause = thrown instanceof EndpointError ? thrown.cause : thrown;
		return cause instanceof Error ? cause : new Error(String(cause));
	}
	throw new Error("expected a rejection");
};

const personalBody = {
	type: "GITHUB_REPOSITORY",
	name: "Dotfiles",
	slug: "dotfiles",
	properties: { owner: "ada", repository: "dotfiles" },
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("benefit routes run plugin validateBenefit", () => {
	it("create rejects a personal repository with 422 before writing", async () => {
		stubGithubApi();
		const { context, writes } = buildContext([githubPlugin()]);

		const error = await rejection(
			createBenefitEndpoint()({
				body: personalBody,
				context,
			}),
		);

		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			errorCode: "BENEFIT_INVALID_PROPERTIES",
			statusCode: 422,
		});
		expect(writes).toEqual([]);
	});

	it("create writes without any GitHub check when the github plugin is not installed", async () => {
		const paths = stubGithubApi();
		const { context, writes } = buildContext([]);

		await createBenefitEndpoint()({
			body: personalBody,
			context,
		});

		expect(writes).toEqual(["createBenefit"]);
		expect(paths).toEqual([]);
	});

	it("update checks the new properties against the stored type and rejects an unavailable repository", async () => {
		const paths = stubGithubApi();
		const { context, writes } = buildContext([githubPlugin()]);

		const error = await rejection(
			updateBenefitEndpoint()({
				params: { id: BENEFIT_ID },
				body: { properties: { owner: "acme", repository: "secret" } },
				context,
			}),
		);

		expect(error).toMatchObject({
			errorCode: "BENEFIT_INVALID_PROPERTIES",
			statusCode: 422,
		});
		expect(paths).toEqual(["/repos/acme/secret"]);
		expect(writes).toEqual([]);
	});

	it("update without properties runs no check", async () => {
		const paths = stubGithubApi();
		const { context, writes } = buildContext([githubPlugin()]);

		await updateBenefitEndpoint()({
			params: { id: BENEFIT_ID },
			body: { name: "Renamed" },
			context,
		});

		expect(paths).toEqual([]);
		expect(writes).toEqual(["updateBenefit"]);
	});
});
