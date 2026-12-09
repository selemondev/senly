import { afterEach, describe, expect, it, vi } from "vitest";

import type { GithubRepository } from "../../src/lanes/domain/contract";
import {
	GITHUB_NOT_CONFIGURED,
	isGithubNotConfigured,
	isPersonalRepository,
	NO_REPOSITORIES,
	REPOSITORIES_FAILED,
	repositoriesFailure,
	repositoryChoices,
	repositoryFieldState,
	repositoryKey,
	SEARCH_REPOSITORIES,
	seatWarning,
	splitRepositoryKey,
	storedRepositoryKey,
} from "../src/components/github-repository-picker";
import type {
	RepositoryFieldInput,
	RepositoryFieldState,
} from "../src/components/github-repository-picker";
import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { explainDomainError } from "../src/lib/domain-errors";
import {
	emptyBenefitForm,
	validateBenefitCreate,
	withBenefitName,
} from "../src/routes/benefits/benefit-form";

const repo = (patch: Partial<GithubRepository> = {}): GithubRepository => ({
	owner: "acme",
	name: "sdk",
	private: true,
	ownerType: "Organization",
	paidPlan: true,
	...patch,
});

describe("repositoryChoices", () => {
	it("lists each repository as owner/name in the order given", () => {
		const rows = [repo(), repo({ name: "web" })];
		expect(repositoryChoices(rows, null)).toEqual([
			{ key: "acme/sdk", repository: rows[0] },
			{ key: "acme/web", repository: rows[1] },
		]);
	});

	it("keeps a stored repository the list no longer has", () => {
		expect(repositoryChoices([repo()], "old-org/legacy")).toEqual([
			{ key: "acme/sdk", repository: repo() },
			{ key: "old-org/legacy", repository: null },
		]);
		expect(repositoryChoices([], "old-org/legacy")).toEqual([
			{ key: "old-org/legacy", repository: null },
		]);
	});

	it("does not repeat a stored repository that is still listed", () => {
		expect(repositoryChoices([repo()], "acme/sdk")).toEqual([
			{ key: "acme/sdk", repository: repo() },
		]);
	});

	it("matches a stored repository to a listed one whatever its letter case", () => {
		expect(repositoryChoices([repo()], "Acme/SDK")).toEqual([
			{ key: "acme/sdk", repository: repo() },
		]);
	});
});

describe("repositoryFieldState", () => {
	const field = (
		patch: Partial<RepositoryFieldInput> = {},
	): RepositoryFieldState =>
		repositoryFieldState({
			owner: "acme",
			repository: "sdk",
			rows: [repo()],
			failed: false,
			...patch,
		});

	it("shows nothing before a repository is chosen", () => {
		expect(field({ owner: "", repository: "" })).toEqual({
			value: null,
			note: null,
			seat: null,
		});
		expect(field({ repository: "", failed: true })).toEqual({
			value: null,
			note: null,
			seat: null,
		});
	});

	it("shows the listed repository and its seat warning", () => {
		expect(field()).toEqual({
			value: "acme/sdk",
			note: null,
			seat: "Each customer takes a paid seat in acme.",
		});
		expect(field({ rows: [repo({ private: false })] }).seat).toBeNull();
	});

	it("shows the listed spelling when the stored value differs only in case", () => {
		expect(field({ owner: "ACME", repository: "Sdk" })).toEqual({
			value: "acme/sdk",
			note: null,
			seat: "Each customer takes a paid seat in acme.",
		});
	});

	it("names a stored repository the list no longer has", () => {
		expect(field({ owner: "old-org", repository: "legacy" })).toEqual({
			value: "old-org/legacy",
			note: { kind: "unlisted", key: "old-org/legacy" },
			seat: null,
		});
		expect(field({ rows: [] }).note).toEqual({
			kind: "unlisted",
			key: "acme/sdk",
		});
	});

	it("keeps the stored repository visible under any list failure", () => {
		expect(field({ failed: true })).toEqual({
			value: "acme/sdk",
			note: { kind: "stored", key: "acme/sdk" },
			seat: null,
		});
		expect(field({ failed: true, rows: undefined }).note).toEqual({
			kind: "stored",
			key: "acme/sdk",
		});
	});

	it("adds no note while the list is loading", () => {
		expect(field({ rows: undefined })).toEqual({
			value: "acme/sdk",
			note: null,
			seat: null,
		});
	});
});

describe("picker copy", () => {
	it("uses the search placeholder and the empty-list instruction", () => {
		expect(SEARCH_REPOSITORIES).toBe("Search repositories");
		expect(NO_REPOSITORIES).toBe(
			"No repositories the GitHub credential can administer. Give the GitHub token or app admin access to a repository, then come back.",
		);
	});
});

describe("isPersonalRepository", () => {
	it("marks repositories owned by a user account, never an organization", () => {
		expect(isPersonalRepository(repo({ ownerType: "User" }))).toBe(true);
		expect(isPersonalRepository(repo())).toBe(false);
		expect(isPersonalRepository(null)).toBe(false);
		expect(isPersonalRepository(undefined)).toBe(false);
	});
});

describe("seatWarning", () => {
	it("names the organization for a private repository on a paid plan", () => {
		expect(seatWarning(repo())).toBe(
			"Each customer takes a paid seat in acme.",
		);
	});

	it("stays silent for public, free-plan, unknown-plan and personal repositories", () => {
		expect(seatWarning(repo({ private: false }))).toBeNull();
		expect(seatWarning(repo({ paidPlan: false }))).toBeNull();
		expect(seatWarning(repo({ paidPlan: null }))).toBeNull();
		expect(seatWarning(repo({ ownerType: "User" }))).toBeNull();
		expect(seatWarning(null)).toBeNull();
		expect(seatWarning(undefined)).toBeNull();
	});
});

describe("repository keys", () => {
	it("splits a picked key back into owner and repository", () => {
		expect(splitRepositoryKey("acme/sdk")).toEqual({
			owner: "acme",
			repository: "sdk",
		});
		expect(splitRepositoryKey(repositoryKey("my-org", "a.b_c"))).toEqual({
			owner: "my-org",
			repository: "a.b_c",
		});
	});

	it("clears both properties when the pick is cleared", () => {
		expect(splitRepositoryKey(null)).toEqual({ owner: "", repository: "" });
	});

	it("reads a stored value only when both owner and repository are set", () => {
		expect(storedRepositoryKey("acme", "sdk")).toBe("acme/sdk");
		expect(storedRepositoryKey(" acme ", " sdk ")).toBe("acme/sdk");
		expect(storedRepositoryKey("acme", "")).toBeNull();
		expect(storedRepositoryKey("", "sdk")).toBeNull();
	});

	it("submits the pick as separate owner and repository properties", () => {
		const values = {
			...withBenefitName(
				{ ...emptyBenefitForm(), type: "GITHUB_REPOSITORY" },
				"Source access",
			),
			...splitRepositoryKey("acme/sdk"),
			permission: "pull",
		};
		const verdict = validateBenefitCreate(values);
		if (verdict.state !== "ready") throw new Error("expected a ready create");
		expect(verdict.input.properties).toEqual({
			owner: "acme",
			repository: "sdk",
			permission: "pull",
		});
	});
});

describe("repository list failures", () => {
	it("recognizes an instance without the github plugin", () => {
		expect(
			isGithubNotConfigured(
				new DomainLaneError(
					"github_not_configured",
					GITHUB_NOT_CONFIGURED,
					404,
				),
			),
		).toBe(true);
		expect(
			isGithubNotConfigured(
				new DomainLaneError("github_repositories_unavailable", "x", 502),
			),
		).toBe(false);
		expect(isGithubNotConfigured(null)).toBe(false);
	});

	it("shows GitHub's own message when GitHub refused the list", () => {
		const refused = new DomainLaneError(
			"github_repositories_unavailable",
			"GitHub answered 401 when listing repositories.",
			502,
		);
		expect(repositoriesFailure(refused)).toBe(
			"GitHub answered 401 when listing repositories.",
		);
		expect(explainDomainError(refused).body).toBe(
			"GitHub answered 401 when listing repositories.",
		);
		expect(repositoriesFailure(new Error("socket hang up"))).toBe(
			REPOSITORIES_FAILED,
		);
	});
});

describe("domain client GitHub repositories", () => {
	const CONNECTOR: ConnectorClient = {
		id: "4983:tok-abcd",
		baseUrl: "http://127.0.0.1:4983",
		target: "http://127.0.0.1:4983",
		handshake: () => Promise.reject(new Error("never handshakes")),
	};
	const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };
	const URL_ =
		"http://127.0.0.1:4983/api/studio/domain/benefits/github-repositories";

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	type JsonValue =
		| string
		| number
		| boolean
		| null
		| readonly JsonValue[]
		| { readonly [key: string]: JsonValue };

	const stub = (body: JsonValue, status: number): string[] => {
		const urls: string[] = [];
		vi.stubGlobal("fetch", (url: string) => {
			urls.push(url);
			return Promise.resolve(
				new Response(JSON.stringify(body), {
					status,
					headers: { "content-type": "application/json" },
				}),
			);
		});
		return urls;
	};

	const rejectedError = async <T>(promise: Promise<T>): Promise<Error> => {
		try {
			await promise;
		} catch (cause) {
			if (cause instanceof Error) return cause;
			throw new Error(`expected rejection with Error, got ${String(cause)}`);
		}
		throw new Error("expected promise to reject");
	};

	it("reads the list from the benefits lane", async () => {
		const list = { data: [repo(), repo({ ownerType: "User", owner: "ada" })] };
		const urls = stub(list, 200);
		await expect(
			createDomainClient(CONNECTOR, PAIRING).listGithubRepositories(),
		).resolves.toEqual(list);
		expect(urls).toEqual([URL_]);
	});

	it("raises github_not_configured as a lane error", async () => {
		stub(
			{ code: "github_not_configured", message: GITHUB_NOT_CONFIGURED },
			404,
		);
		const failure = await rejectedError(
			createDomainClient(CONNECTOR, PAIRING).listGithubRepositories(),
		);
		expect(failure).toBeInstanceOf(DomainLaneError);
		expect(failure).toMatchObject({
			code: "github_not_configured",
			status: 404,
		});
	});
});
