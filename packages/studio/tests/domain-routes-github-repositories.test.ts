import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import type { DomainContext, DomainLane } from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { createRpcJournal, journalPath } from "../src/server/journal";
import type { RpcJournalEntry } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const PATH = "/benefits/github-repositories";
const BEN_ID = "ben_00000000-0000-4000-8000-00000000a000";

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

type Recorded = { method: string; args: unknown[] };

const recordingLane = () => {
	const calls: Recorded[] = [];
	const record =
		(method: string) =>
		(...args: unknown[]): Promise<never> => {
			calls.push({ method, args });
			// SAFETY: tests assert the route forwards the raw sentinel payload from this lane double.
			return Promise.resolve({ recorded: method } as never);
		};
	const partial: Partial<DomainLane> = {
		getBenefit: record("getBenefit"),
		listGithubRepositories: record("listGithubRepositories"),
		updateBenefit: record("updateBenefit"),
	};
	// SAFETY: only the benefit and GitHub repository routes under test are invoked on this recording double.
	const lane = partial as DomainLane;
	return { lane, calls };
};

const laneWithEndpoints = (
	pluginEndpoints: DomainContext["pluginEndpoints"],
): DomainLane => {
	const partialCtx: Partial<DomainContext> = { pluginEndpoints };
	// SAFETY: readGithubRepositories only accesses ctx.pluginEndpoints.
	const ctx = partialCtx as DomainContext;
	return createDomainLane({
		ctxPromise: Promise.resolve(ctx),
		api: null,
	});
};

type GithubRepoRecord = {
	owner: string;
	name: string;
	private: boolean;
	owner_type: string;
	paid_plan: boolean | null;
};

type GithubRepoResponse =
	| { object: "list"; data: GithubRepoRecord[] }
	| { data: Array<{ full_name: string }> };

type PluginNamespace = {
	listRepositories?: (
		input?: Record<string, string>,
	) => Promise<GithubRepoResponse>;
	otherEndpoint?: () => null;
};

const registry = (
	namespaces: Record<string, PluginNamespace>,
): NonNullable<DomainContext["pluginEndpoints"]> => ({
	get: (namespace) => namespaces[namespace] ?? null,
});

const serve = async (
	lane: DomainLane,
): Promise<{
	status: number;
	body: unknown;
}> => {
	const url = domainUrl(PATH);
	const match = matchDomainRoute(domainRoutes(lane), url, "GET");
	if (!match.ok) throw new Error(`expected GET ${PATH} to match`);
	return match.route.handle(url);
};

describe("studio domain GitHub repositories route", () => {
	it("resolves GET /benefits/github-repositories to its own op and lane read", async () => {
		const { lane, calls } = recordingLane();
		const url = domainUrl(PATH);
		const match = matchDomainRoute(domainRoutes(lane), url, "GET");
		if (!match.ok) throw new Error(`expected GET ${PATH} to match`);
		expect(match.route.op).toBe("benefits.github_repositories");
		expect(await match.route.handle(url)).toEqual({
			status: 200,
			body: { recorded: "listGithubRepositories" },
		});
		expect(calls).toEqual([{ method: "listGithubRepositories", args: [] }]);
	});

	it("leaves a benefit id on benefits.get", () => {
		const match = matchDomainRoute(
			domainRoutes(recordingLane().lane),
			domainUrl(`/benefits/${BEN_ID}`),
			"GET",
		);
		if (!match.ok) throw new Error("expected the benefit route to match");
		expect(match.route.op).toBe("benefits.get");
	});
});

describe("studio domain GitHub repositories read", () => {
	it("maps the plugin's list to owner, name, private, owner type and paid plan", async () => {
		const seen: Array<Record<string, string> | undefined> = [];
		const lane = laneWithEndpoints(
			registry({
				github: {
					listRepositories: (input?: Record<string, string>) => {
						seen.push(input);
						return Promise.resolve({
							object: "list",
							data: [
								{
									owner: "acme",
									name: "sdk",
									private: true,
									owner_type: "Organization",
									paid_plan: true,
								},
								{
									owner: "ada",
									name: "notes",
									private: false,
									owner_type: "User",
									paid_plan: null,
								},
							],
						});
					},
				},
			}),
		);
		expect(await serve(lane)).toEqual({
			status: 200,
			body: {
				data: [
					{
						owner: "acme",
						name: "sdk",
						private: true,
						ownerType: "Organization",
						paidPlan: true,
					},
					{
						owner: "ada",
						name: "notes",
						private: false,
						ownerType: "User",
						paidPlan: null,
					},
				],
			},
		});
		expect(seen).toEqual([undefined]);
	});

	it("answers github_not_configured 404 without the plugin, its endpoint or a registry", async () => {
		const expected = {
			status: 404,
			body: {
				code: "github_not_configured",
				message: "Add the github plugin to createSenly to pick a repository.",
			},
		};
		expect(await serve(laneWithEndpoints(registry({})))).toEqual(expected);
		expect(
			await serve(
				laneWithEndpoints(registry({ github: { otherEndpoint: () => null } })),
			),
		).toEqual(expected);
		expect(await serve(laneWithEndpoints(undefined))).toEqual(expected);
	});

	it("maps GITHUB_REPOSITORIES_UNAVAILABLE to a 502 carrying GitHub's message", async () => {
		const message = "GitHub answered 401 when listing repositories.";
		const apiError = Object.assign(new Error(message), {
			errorCode: "GITHUB_REPOSITORIES_UNAVAILABLE",
			statusCode: 502,
		});
		const pluginError = Object.assign(new Error(message), {
			pluginId: "github",
			code: "GITHUB_REPOSITORIES_UNAVAILABLE",
			statusCode: 502,
		});
		const wrapped = Object.assign(new Error("endpoint failed"), {
			cause: apiError,
		});
		for (const thrown of [apiError, pluginError, wrapped]) {
			const lane = laneWithEndpoints(
				registry({
					github: { listRepositories: () => Promise.reject(thrown) },
				}),
			);
			expect(await serve(lane)).toEqual({
				status: 502,
				body: { code: "github_repositories_unavailable", message },
			});
		}
	});

	it("keeps any other plugin failure on the generic read failure", async () => {
		const lane = laneWithEndpoints(
			registry({
				github: {
					listRepositories: () =>
						Promise.reject(new Error("token ghp_secret leaked")),
				},
			}),
		);
		const result = await serve(lane);
		expect(result.status).toBe(501);
		expect(result.body).toMatchObject({ code: "domain_unavailable" });
		expect(JSON.stringify(result.body)).not.toContain("ghp_secret");
	});

	it("refuses a list in a shape it does not read", async () => {
		const lane = laneWithEndpoints(
			registry({
				github: {
					listRepositories: () =>
						Promise.resolve({ data: [{ full_name: "acme/sdk" }] }),
				},
			}),
		);
		expect(await serve(lane)).toMatchObject({
			status: 501,
			body: { code: "domain_unavailable" },
		});
	});
});

describe("studio domain GitHub repositories on a read-only connector", () => {
	const sandboxes: string[] = [];

	afterAll(async () => {
		await Promise.all(
			sandboxes.map((root) => rm(root, { recursive: true, force: true })),
		);
	});

	const entries = async (root: string): Promise<RpcJournalEntry[]> => {
		for (let attempt = 0; attempt < 80; attempt++) {
			const found = (await readFile(journalPath(root), "utf8").catch(() => ""))
				.split("\n")
				.filter((line) => line !== "")
				.map((line) => {
					// SAFETY: createRpcJournal serializes RpcJournalEntry objects as JSONL lines.
					return JSON.parse(line) as RpcJournalEntry;
				});
			if (found.length >= 1) return found;
			const { promise, resolve } = Promise.withResolvers<void>();
			setTimeout(resolve, 25);
			await promise;
		}
		throw new Error("the journal never reached 1 entry");
	};

	it("serves the list and journals benefits.github_repositories", async () => {
		const { lane, calls } = recordingLane();
		const token = generatePairingToken();
		const root = join(
			tmpdir(),
			`senly-studio-github-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(root, { recursive: true });
		sandboxes.push(root);
		const server = await bootOnFreePort((port) =>
			startStudioConnector({
				port,
				token,
				handshake: buildHandshake({
					connectorVersion: "0.0.0",
					apiVersion: "2026-11-26",
					appName: "studio-github-read-only-test",
					nodeEnv: "development",
					readOnly: true,
					testClocks: false,
					billingTimeZone: "Africa/Nairobi",
				}),
				domain: domainRoutes(lane),
				journal: createRpcJournal({ root }),
			}),
		);

		try {
			const response = await fetch(`${server.url}${DOMAIN_LANE_BASE}${PATH}`, {
				headers: { "x-studio-token": token },
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				recorded: "listGithubRepositories",
			});
			expect(calls).toEqual([{ method: "listGithubRepositories", args: [] }]);

			const journaled = await entries(root);
			expect(journaled.map((entry) => [entry.op, entry.status])).toEqual([
				["benefits.github_repositories", 200],
			]);
		} finally {
			await server.stop();
		}
	});
});
