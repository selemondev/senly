import { describe, expect, it } from "vitest";

import type { CloudflareClient } from "@/core/plugins/tunnel/cloudflare";
import {
	CloudflareApiError,
	createCloudflareClient,
} from "@/core/plugins/tunnel/cloudflare";

const envelope = <T>(result: T) =>
	new Response(JSON.stringify({ success: true, result, errors: [] }), {
		status: 200,
	});

const errorEnvelope = (status: number, message: string) =>
	new Response(
		JSON.stringify({
			success: false,
			result: null,
			errors: [{ code: 1, message }],
		}),
		{ status },
	);

type RecordedRequest = { path: string; init?: RequestInit };

const clientWith = (
	handler: (request: RecordedRequest) => Response | Promise<Response>,
): { client: CloudflareClient; requests: RecordedRequest[] } => {
	const requests: RecordedRequest[] = [];
	const client = createCloudflareClient({
		accountId: "acct1",
		apiToken: "tok",
		fetch: async (path, init) => {
			const request = { path, init };
			requests.push(request);
			return handler(request);
		},
	});
	return { client, requests };
};

describe("createCloudflareClient", () => {
	it("finds a tunnel by name and returns null when absent", async () => {
		const tunnels = [{ id: "t1", name: "senly-app", status: "healthy" }];
		const { client, requests } = clientWith((request) => {
			const first = request.path.includes("?name=") && requests.length === 1;
			return envelope(first ? tunnels : []);
		});

		const found = await client.findTunnelByName("senly-app");
		expect(found?.id).toBe("t1");
		expect(requests[0].path).toContain(
			"/accounts/acct1/cfd_tunnel?name=senly-app&is_deleted=false",
		);

		const missing = await client.findTunnelByName("senly-app");
		expect(missing).toBeNull();
	});

	// Cloudflare accepts only "local" or "cloudflare"; "local" keeps ingress on the connector's --url.
	it("creates a locally configured tunnel", async () => {
		const { client, requests } = clientWith((request) =>
			request.path.includes("?name=")
				? envelope([])
				: envelope({ id: "t2", name: "senly-app", status: "down" }),
		);

		const created = await client.createTunnel("senly-app");
		expect(created.id).toBe("t2");
		expect(created).toEqual(await client.createTunnel("senly-app"));
		const createCall = requests.at(-1);
		expect(createCall?.init?.method).toBe("POST");
		expect(JSON.parse(String(createCall?.init?.body))).toEqual({
			name: "senly-app",
			config_src: "local",
		});
	});

	it("fetches the connector token", async () => {
		const { client } = clientWith(() => envelope("connector-token"));

		expect(await client.getTunnelToken("t1")).toBe("connector-token");
	});

	it("no-ops ensureCname when the record already matches", async () => {
		const zones = [{ id: "z1", name: "myapp.dev" }];
		const records = [
			{
				id: "r1",
				type: "CNAME",
				name: "senly.myapp.dev",
				content: "abc123.cfargotunnel.com",
				proxied: true,
			},
		];
		const { client, requests } = clientWith((request) =>
			request.path.includes("/zones?") ? envelope(zones) : envelope(records),
		);

		const result = await client.ensureCname({
			hostname: "senly.myapp.dev",
			tunnelId: "abc123",
		});
		expect(result).toEqual({ created: false, updated: false });
		expect(
			requests.filter((request) => request.path.includes("dns_records")),
		).toHaveLength(1);
	});

	it("creates the CNAME when missing and updates when different", async () => {
		const zones = [{ id: "z1", name: "myapp.dev" }];
		let stale = false;
		const { client, requests } = clientWith((request) => {
			if (request.path.includes("/zones?")) return envelope(zones);
			if (request.init?.method === "POST" || request.init?.method === "PUT")
				return envelope({ id: "r9" });
			return envelope(
				stale
					? [
							{
								id: "r1",
								type: "CNAME",
								name: "senly.myapp.dev",
								content: "old.example.com",
								proxied: true,
							},
						]
					: [],
			);
		});

		const created = await client.ensureCname({
			hostname: "senly.myapp.dev",
			tunnelId: "abc123",
		});
		expect(created).toEqual({ created: true, updated: false });
		const postCall = requests.at(-1);
		expect(postCall?.init?.method).toBe("POST");
		expect(JSON.parse(String(postCall?.init?.body))).toEqual({
			type: "CNAME",
			name: "senly.myapp.dev",
			content: "abc123.cfargotunnel.com",
			proxied: true,
		});

		requests.length = 0;
		stale = true;
		const updated = await client.ensureCname({
			hostname: "senly.myapp.dev",
			tunnelId: "abc123",
		});
		expect(updated).toEqual({ created: false, updated: true });
		expect(requests.at(-1)?.init?.method).toBe("PUT");
	});

	it("picks the longest matching zone suffix", async () => {
		const zones = [
			{ id: "z-short", name: "dev" },
			{ id: "z-long", name: "myapp.dev" },
		];
		const { client, requests } = clientWith((request) =>
			request.path.includes("/zones?") ? envelope(zones) : envelope([]),
		);

		await client.ensureCname({ hostname: "senly.myapp.dev", tunnelId: "t" });
		const dnsCall = requests.find((request) =>
			request.path.includes("/dns_records"),
		);
		expect(dnsCall?.path).toContain("/zones/z-long/dns_records");
	});

	it("throws CloudflareApiError when no zone matches the hostname", async () => {
		const { client } = clientWith((request) =>
			request.path.includes("/zones?")
				? envelope([{ id: "z1", name: "other.dev" }])
				: envelope([]),
		);

		await expect(
			client.ensureCname({ hostname: "senly.myapp.dev", tunnelId: "t" }),
		).rejects.toBeInstanceOf(CloudflareApiError);
	});

	it("throws CloudflareApiError on API failure", async () => {
		const { client } = clientWith(() => errorEnvelope(403, "auth error"));

		await expect(client.findTunnelByName("x")).rejects.toBeInstanceOf(
			CloudflareApiError,
		);
	});
});
