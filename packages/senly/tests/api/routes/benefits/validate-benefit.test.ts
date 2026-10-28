import { ApiError, EndpointError } from "@senly/errors";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createBenefit, updateBenefit } from "@/core/api/routes/benefits";
import type { ResolvedSenlyPlugin } from "@/core/plugins";
import { github } from "@/core/plugins/github";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { createStagedTransaction } from "@/test-support/staged-transaction";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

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
	({
		id: "github",
		namespace: "github",
		plugin: github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
		}),
		pluginContext: {},
	}) as unknown as ResolvedSenlyPlugin;

const buildContext = (plugins: ResolvedSenlyPlugin[]) => {
	const writes: string[] = [];
	const tx = createStagedTransaction();
	const stored = {
		id: BENEFIT_ID,
		object: "benefit",
		type: "GITHUB_REPOSITORY",
		name: "Private repo",
		slug: "private-repo",
		properties: { owner: "acme", repository: "widgets" },
	};
	const context = {
		options: { version: "2026-08-27" },
		version: "2026-08-27",
		appName: "test",
		baseURL: "https://merchant.example.com",
		tunnelURL: "",
		adapter: tx.adapter,
		internalAdapter: {
			createBenefit: async (input: Record<string, unknown>) => {
				writes.push("createBenefit");
				return { ...stored, ...input };
			},
			findBenefitById: async () => stored,
			updateBenefit: async (_id: string, input: Record<string, unknown>) => {
				writes.push("updateBenefit");
				return { ...stored, ...input };
			},
			createEvent: async (input: Record<string, unknown>) => ({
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
			debug: () => {},
			info: () => {},
			warn: () => {},
			error: () => {},
		},
	} as unknown as PaymentContext;
	return { context, writes };
};

const rejection = (promise: Promise<unknown>) =>
	promise.then(
		() => {
			throw new Error("expected a rejection");
		},
		(thrown: unknown) =>
			thrown instanceof EndpointError ? thrown.cause : thrown,
	);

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
			(createBenefit(rateLimiters) as DirectEndpoint)({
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

		await (createBenefit(rateLimiters) as DirectEndpoint)({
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
			(updateBenefit(rateLimiters) as DirectEndpoint)({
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

		await (updateBenefit(rateLimiters) as DirectEndpoint)({
			params: { id: BENEFIT_ID },
			body: { name: "Renamed" },
			context,
		});

		expect(paths).toEqual([]);
		expect(writes).toEqual(["updateBenefit"]);
	});
});
