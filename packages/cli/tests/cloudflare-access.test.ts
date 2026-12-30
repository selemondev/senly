import { describe, expect, it } from "vitest";

import { ensureStudioAccess } from "../src/cloudflare/access";

const options = {
	accountId: "acme",
	apiToken: "private-deploy-token",
	hostname: "studio.example.com",
	owner: "owner@example.com",
};

const existing = {
	id: "app-1",
	name: "Senly Studio (studio.example.com)",
	aud: "app-audience",
	domain: "studio.example.com",
	type: "self_hosted",
	destinations: [
		{
			type: "public",
			uri: "studio.example.com",
			overrides: [{ behavior: "public", path_pattern: "/__senly/relay" }],
		},
	],
	allowed_idps: ["otp-1"],
	policies: [
		{ decision: "allow", include: [{ email: { email: "owner@example.com" } }] },
	],
};

function account(
	input: {
		apps?: object[];
		readback?: object;
		providers?: object[];
		organization?: Response;
	} = {},
) {
	const writes: unknown[] = [];
	const apps = [...(input.apps ?? [])];
	const providers = input.providers ?? [
		{ id: "login", type: "google" },
		{ id: "otp-1", type: "onetimepin" },
	];
	const fetch = async (url: string, init: RequestInit) => {
		const { pathname, searchParams } = new URL(url);
		const path = pathname.replace("/client/v4/accounts/acme/access/", "");
		const ok = <T>(result: T) => Response.json({ success: true, result });
		const page = Number(searchParams.get("page") ?? 1);
		const list = (rows: object[]) =>
			Response.json({
				success: true,
				result: rows.slice(page - 1, page),
				result_info: {
					page,
					per_page: 1,
					total_count: rows.length,
					total_pages: rows.length,
				},
			});
		if (init.method === "POST" && path === "apps") {
			const app = JSON.parse(String(init.body));
			writes.push(app);
			const created = { ...app, id: "app-1", aud: "app-audience" };
			apps.push(created);
			return ok(created);
		}
		if (path === "organizations")
			return (
				input.organization ?? ok({ auth_domain: "acme.cloudflareaccess.com" })
			);
		if (path === "identity_providers") return list(providers);
		if (path === "apps") return list(apps);
		if (path === "apps/app-1") return ok(input.readback ?? apps.at(-1));
		throw new Error("Unexpected Access endpoint.");
	};
	return { writes, deploy: () => ensureStudioAccess({ ...options, fetch }) };
}

describe("Cloudflare Access for production Studio", () => {
	it("creates one owner-only application and preserves its audience when deployed again", async () => {
		const { deploy, writes } = account({
			apps: [{ id: "elsewhere", domain: "www.example.com" }],
		});
		const access = {
			aud: "app-audience",
			issuer: "https://acme.cloudflareaccess.com",
		};
		expect(await deploy()).toEqual(access);
		expect(await deploy()).toEqual(access);
		expect(writes).toHaveLength(1);
		expect(writes[0]).toMatchObject({
			type: "self_hosted",
			domain: "studio.example.com",
			allowed_idps: ["otp-1"],
			allow_authenticate_via_warp: false,
			options_preflight_bypass: false,
			destinations: [
				{
					type: "public",
					uri: "studio.example.com",
					overrides: [{ behavior: "public", path_pattern: "/__senly/relay" }],
				},
			],
			policies: [
				{
					decision: "allow",
					include: [{ email: { email: "owner@example.com" } }],
				},
			],
		});
	});

	it("refuses a conflicting destination on a later page", async () => {
		const { deploy, writes } = account({
			apps: [
				existing,
				{ id: "foreign", destinations: [{ uri: "*.example.com/api" }] },
			],
		});
		await expect(deploy()).rejects.toThrow(
			"Another Cloudflare Access application",
		);
		expect(writes).toHaveLength(0);
	});

	it("refuses to change ownership on redeployment", async () => {
		const { deploy, writes } = account({
			apps: [existing],
			readback: {
				...existing,
				policies: [
					{
						decision: "allow",
						include: [{ email: { email: "someone@example.com" } }],
					},
				],
			},
		});
		await expect(deploy()).rejects.toThrow("Studio owner");
		expect(writes).toHaveLength(0);
	});

	it("rejects an unexpected public path on readback after creation", async () => {
		const { deploy } = account({
			readback: {
				...existing,
				destinations: [
					{
						type: "public",
						uri: "studio.example.com",
						overrides: [{ behavior: "public", path_pattern: "/*" }],
					},
				],
			},
		});
		await expect(deploy()).rejects.toThrow("relay path");
	});

	it("refuses extra rules even when the owner matches", async () => {
		const { deploy } = account({
			apps: [
				{
					...existing,
					policies: [
						...existing.policies,
						{ decision: "bypass", include: [{ everyone: {} }] },
					],
				},
			],
		});
		await expect(deploy()).rejects.toThrow("Studio owner");
	});

	it("requires an existing Zero Trust organization and keeps token details private", async () => {
		const { deploy, writes } = account({
			organization: new Response(options.apiToken, { status: 404 }),
		});
		await expect(deploy()).rejects.toThrow(
			/^Create a Cloudflare Zero Trust organization before deploying Studio\.$/,
		);
		expect(writes).toHaveLength(0);
	});

	it("does not enable account-wide identity providers on its own", async () => {
		const { deploy, writes } = account({
			providers: [{ id: "login", type: "google" }],
		});
		await expect(deploy()).rejects.toThrow("One-time PIN");
		expect(writes).toHaveLength(0);
	});
});
