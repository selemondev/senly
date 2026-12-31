import { describe, expect, it } from "vitest";

import type { CloudflareClient } from "@/core/plugins/tunnel/cloudflare";
import {
	CloudflarePermissionError,
	checkTunnelPermission,
	createCloudflareClient,
} from "@/core/plugins/tunnel/cloudflare";

const envelope = <T>(result: T) =>
	new Response(JSON.stringify({ success: true, result, errors: [] }), {
		status: 200,
	});

const errorEnvelope = (status: number, message: string, code = 1) =>
	new Response(
		JSON.stringify({
			success: false,
			result: null,
			errors: [{ code, message }],
		}),
		{ status },
	);

type RecordedRequest = { path: string; init?: RequestInit };
type CloudflareTestClient = {
	client: CloudflareClient;
	requests: RecordedRequest[];
};

const jsonBody = (request: RecordedRequest | undefined) =>
	JSON.parse(String(request?.init?.body ?? ""));

const clientWith = (
	handler: (request: RecordedRequest) => Response | Promise<Response>,
): CloudflareTestClient => {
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

describe("relay script", () => {
	it("reads the deployed hash from the script settings", async () => {
		const { client, requests } = clientWith(() =>
			envelope({
				bindings: [
					{ name: "RELAY", type: "durable_object_namespace" },
					{ name: "SENLY_RELAY_HASH", type: "plain_text", text: "abc123" },
				],
			}),
		);

		expect(await client.getRelayHash("senly-app")).toBe("abc123");
		expect(requests[0]?.path).toBe(
			"https://api.cloudflare.com/client/v4/accounts/acct1/workers/scripts/senly-app/settings",
		);
	});

	it("reports no hash when the script does not exist or has no hash binding", async () => {
		const missing = clientWith(() => errorEnvelope(404, "not found"));
		expect(await missing.client.getRelayHash("senly-app")).toBeNull();

		const bare = clientWith(() => envelope({ bindings: [] }));
		expect(await bare.client.getRelayHash("senly-app")).toBeNull();
	});

	it("protects existing unrelated Workers and callback Workers for other domains", async () => {
		const bare = clientWith(() => envelope({ bindings: [] }));
		await expect(
			bare.client.getRelayHash("senly-app", "pay.example.com"),
		).rejects.toThrow("different Worker name");
		const other = clientWith(() =>
			envelope({
				bindings: [
					{ name: "SENLY_RELAY_HASH", type: "plain_text", text: "existing" },
					{
						name: "SENLY_RELAY_HOSTNAME",
						type: "plain_text",
						text: "other.example.com",
					},
				],
			}),
		);
		await expect(
			other.client.getRelayHash("senly-app", "pay.example.com"),
		).rejects.toThrow("different Worker name");
		expect(
			await other.client.getRelayHash("senly-app", "other.example.com"),
		).toBe("existing");
	});

	it("uploads the module as multipart with the Durable Object class, bindings and exports", async () => {
		const { client, requests } = clientWith(() =>
			envelope({ id: "senly-app" }),
		);

		await client.uploadRelay({
			scriptName: "senly-app",
			source: "export default {};",
			hash: "h1",
			bindings: [{ type: "plain_text", name: "SENLY_RELAY_HASH", text: "h1" }],
		});

		const [request] = requests;
		expect(request?.init?.method).toBe("PUT");
		expect(request?.path).toBe(
			"https://api.cloudflare.com/client/v4/accounts/acct1/workers/scripts/senly-app",
		);
		expect(request?.init?.headers).toEqual({ Authorization: "Bearer tok" });
		const form = request?.init?.body;
		expect(form).toBeInstanceOf(FormData);
		if (!(form instanceof FormData)) {
			throw new Error("expected FormData body");
		}
		const metadataEntry = form.get("metadata");
		expect(metadataEntry).toBeInstanceOf(Blob);
		if (!(metadataEntry instanceof Blob)) {
			throw new Error("expected Blob metadata");
		}
		const metadata = JSON.parse(await metadataEntry.text());
		expect(metadata).toEqual({
			main_module: "worker.js",
			compatibility_date: "2025-09-01",
			compatibility_flags: ["nodejs_compat", "enable_request_signal"],
			bindings: [{ type: "plain_text", name: "SENLY_RELAY_HASH", text: "h1" }],
			exports: { SenlyRelay: { type: "durable-object", storage: "sqlite" } },
		});
		const module = form.get("worker.js");
		expect(module).toBeInstanceOf(File);
		if (!(module instanceof File)) {
			throw new Error("expected File module");
		}
		expect(module.type).toBe("application/javascript+module");
		expect(module.name).toBe("worker.js");
		expect(await module.text()).toBe("export default {};");
	});

	it("names the Workers Scripts permission when an upload is refused", async () => {
		const { client } = clientWith(() =>
			errorEnvelope(403, "Authentication error"),
		);

		let error: Error | null = null;
		try {
			await client.uploadRelay({
				scriptName: "senly-app",
				source: "",
				hash: "h",
				bindings: [],
			});
		} catch (caught) {
			error = caught instanceof Error ? caught : new Error(String(caught));
		}

		expect(error).toBeInstanceOf(CloudflarePermissionError);
		if (!(error instanceof CloudflarePermissionError)) {
			throw new Error("expected CloudflarePermissionError");
		}
		expect(error.message).toContain("Workers Scripts Write (account)");
	});
});

describe("permission probe", () => {
	it("counts the permission as granted only for a 404 with error code 10007", async () => {
		const { client, requests } = clientWith(() =>
			errorEnvelope(404, "This Worker does not exist", 10007),
		);

		expect(await client.probeScriptsPermission()).toEqual({
			status: "granted",
		});
		expect(requests[0]?.init?.method).toBe("PATCH");
		expect(requests[0]?.path).toMatch(
			/\/accounts\/acct1\/workers\/scripts\/senly-permission-probe-[0-9a-f]{8}\/settings$/,
		);
	});

	it.each([
		[404, 9999],
		[400, 10007],
		[500, 1],
		[429, 1],
	])(
		"reports status %i with error code %i as unknown and names the status",
		async (status, code) => {
			const { client } = clientWith(() => errorEnvelope(status, "odd", code));

			expect(await client.probeScriptsPermission()).toEqual({
				status: "unknown",
				httpStatus: status,
				message: `Cloudflare answered the permission test with status ${status}.`,
			});
		},
	);

	it("reports the permission as missing for a 401 or 403", async () => {
		const { client } = clientWith(() =>
			errorEnvelope(403, "Authentication error"),
		);

		expect(await client.probeScriptsPermission()).toMatchObject({
			status: "missing",
			permission: "Workers Scripts Write (account)",
		});
	});

	it("fails the start check for a missing permission but not for an unknown answer", async () => {
		const missing = clientWith(() =>
			errorEnvelope(403, "Authentication error"),
		);
		await expect(missing.client.assertScriptsWritable()).rejects.toBeInstanceOf(
			CloudflarePermissionError,
		);

		const unknown = clientWith(() => errorEnvelope(500, "boom"));
		await expect(
			unknown.client.assertScriptsWritable(),
		).resolves.toBeUndefined();
	});
});

describe("zone", () => {
	it("picks the zone with the longest matching name", async () => {
		const { client } = clientWith(() =>
			envelope([
				{ id: "z1", name: "myapp.dev" },
				{ id: "z2", name: "dev.myapp.dev" },
				{ id: "z3", name: "other.dev" },
			]),
		);

		expect((await client.findZone("pay.dev.myapp.dev")).id).toBe("z2");
	});

	it("fails when no zone matches the hostname", async () => {
		const { client } = clientWith(() =>
			envelope([{ id: "z1", name: "other.dev" }]),
		);

		await expect(client.findZone("pay.myapp.dev")).rejects.toThrow(
			'No Cloudflare zone in account acct1 matches hostname "pay.myapp.dev"',
		);
	});
});

describe("tunnel permission probe", () => {
	it("is granted when the tunnel list answers 200", async () => {
		const { client, requests } = clientWith(() => envelope([]));

		expect(await client.probeTunnelsPermission()).toEqual({
			status: "granted",
		});
		expect(requests[0]?.path).toContain("/accounts/acct1/cfd_tunnel?");
	});

	it("is missing for a 403 and unknown with the status for a 400", async () => {
		const missing = clientWith(() => errorEnvelope(403, "no"));
		expect(await missing.client.probeTunnelsPermission()).toMatchObject({
			status: "missing",
			permission: "Cloudflare Tunnel Read (account)",
		});

		const bad = clientWith(() => errorEnvelope(400, "bad"));
		expect(await bad.client.probeTunnelsPermission()).toMatchObject({
			status: "unknown",
			httpStatus: 400,
		});
	});

	it("checkTunnelPermission names every missing permission", async () => {
		const result = await checkTunnelPermission({
			accountId: "acct1",
			apiToken: "tok",
			fetch: async () => errorEnvelope(403, "no"),
		});

		expect(result).toMatchObject({
			status: "missing",
			permissions: [
				"Workers Scripts Write (account)",
				"Cloudflare Tunnel Read (account)",
			],
		});
	});

	it("checkTunnelPermission reports a network error with status 0", async () => {
		const result = await checkTunnelPermission({
			accountId: "acct1",
			apiToken: "tok",
			fetch: async () => {
				throw new Error("fetch failed");
			},
		});

		expect(result).toMatchObject({ status: "unknown", httpStatus: 0 });
	});
});

describe("DNS record", () => {
	type DnsRecordFixture = {
		id: string;
		type: string;
		name: string;
		content: string;
		proxied: boolean;
	};
	const record = (overrides: Partial<DnsRecordFixture>): DnsRecordFixture => ({
		id: "r1",
		type: "CNAME",
		name: "pay.myapp.dev",
		content: "x",
		proxied: true,
		...overrides,
	});
	const input = {
		zoneId: "z1",
		hostname: "pay.myapp.dev",
		tunnelName: "senly-my-app",
	};
	const withRecords = (
		records: DnsRecordFixture[],
		tunnel: { name: string } | null = { name: "senly-my-app" },
	) =>
		clientWith((request) => {
			if (request.path.includes("/cfd_tunnel/")) {
				return tunnel ? envelope(tunnel) : errorEnvelope(404, "not found");
			}
			return request.init?.method === undefined
				? envelope(records)
				: envelope({});
		});

	it("creates a proxied AAAA record to 100:: when the hostname has none", async () => {
		const { client, requests } = withRecords([]);

		expect(await client.ensureOriginlessRecord(input)).toBe("created");

		expect(requests[0]?.path).toContain(
			"/zones/z1/dns_records?name.exact=pay.myapp.dev",
		);
		expect(jsonBody(requests[1])).toEqual({
			type: "AAAA",
			name: "pay.myapp.dev",
			content: "100::",
			proxied: true,
		});
	});

	it("looks only at A, AAAA and CNAME records", async () => {
		const { client, requests } = withRecords([
			record({ id: "t1", type: "TXT", content: "v=spf1" }),
			record({ id: "m1", type: "MX", content: "mail.example.com" }),
		]);

		expect(await client.ensureOriginlessRecord(input)).toBe("created");
		expect(requests[1]?.init?.method).toBe("POST");
	});

	it("moves a CNAME to a tunnel that Senly created to the AAAA record", async () => {
		const { client, requests } = withRecords([
			record({ content: "abc-123.cfargotunnel.com" }),
		]);

		expect(await client.ensureOriginlessRecord(input)).toBe("migrated");

		expect(requests[1]?.path).toContain("/accounts/acct1/cfd_tunnel/abc-123");
		expect(requests[2]?.init?.method).toBe("PUT");
		expect(requests[2]?.path).toContain("/zones/z1/dns_records/r1");
		expect(jsonBody(requests[2])).toMatchObject({
			type: "AAAA",
			content: "100::",
			proxied: true,
		});
	});

	it("refuses a CNAME to a tunnel that Senly did not create", async () => {
		const { client, requests } = withRecords(
			[record({ content: "abc-123.cfargotunnel.com" })],
			{ name: "someone-elses-tunnel" },
		);

		await expect(client.ensureOriginlessRecord(input)).rejects.toThrow(
			"points to the tunnel someone-elses-tunnel, which Senly did not create",
		);
		expect(requests.some((request) => request.init?.method === "PUT")).toBe(
			false,
		);
	});

	it("refuses a CNAME to a tunnel that the account does not list", async () => {
		const { client } = withRecords(
			[record({ content: "abc-123.cfargotunnel.com" })],
			null,
		);

		await expect(client.ensureOriginlessRecord(input)).rejects.toThrow(
			"which this Cloudflare account does not list",
		);
	});

	it("names the tunnel permission when the token cannot read tunnels", async () => {
		const { client } = clientWith((request) =>
			request.path.includes("/cfd_tunnel/")
				? errorEnvelope(403, "Authentication error")
				: envelope([record({ content: "abc-123.cfargotunnel.com" })]),
		);

		await expect(client.ensureOriginlessRecord(input)).rejects.toThrow(
			'"Cloudflare Tunnel Read (account)"',
		);
	});

	it("keeps an AAAA record for 100:: that is already proxied", async () => {
		const { client, requests } = withRecords([
			record({ type: "AAAA", content: "100::" }),
		]);

		expect(await client.ensureOriginlessRecord(input)).toBe("unchanged");
		expect(requests).toHaveLength(1);
	});

	it("turns the proxy on for an AAAA record for 100::", async () => {
		const { client, requests } = withRecords([
			record({ type: "AAAA", content: "100::", proxied: false }),
		]);

		expect(await client.ensureOriginlessRecord(input)).toBe("updated");
		expect(requests[1]?.init?.method).toBe("PUT");
	});

	it.each([
		["an A record", record({ type: "A", content: "192.0.2.1" })],
		[
			"an AAAA record for another address",
			record({ type: "AAAA", content: "2001:db8::1" }),
		],
		["a CNAME to another host", record({ content: "app.example.com" })],
	])("refuses %s and changes nothing", async (_name, existing) => {
		const { client, requests } = withRecords([existing]);

		await expect(client.ensureOriginlessRecord(input)).rejects.toThrow(
			/already has this DNS record: .* Senly takes over only a missing record/,
		);
		expect(requests).toHaveLength(1);
	});

	it("refuses a hostname with several address records", async () => {
		const { client } = withRecords([
			record({ id: "r1", type: "AAAA", content: "100::" }),
			record({ id: "r2", type: "A", content: "192.0.2.1" }),
		]);

		await expect(client.ensureOriginlessRecord(input)).rejects.toThrow(
			"AAAA 100::, A 192.0.2.1",
		);
	});

	it("names the DNS permission when the token cannot write DNS", async () => {
		const { client } = clientWith(() =>
			errorEnvelope(403, "Authentication error"),
		);

		await expect(client.ensureOriginlessRecord(input)).rejects.toThrow(
			'"DNS Write (zone)"',
		);
	});
});

describe("route", () => {
	const route = {
		zoneId: "z1",
		pattern: "pay.myapp.dev/*",
		scriptName: "senly-app",
	};

	it("creates the route when none matches the pattern", async () => {
		const { client, requests } = clientWith((request) =>
			request.init?.method === "POST" ? envelope({}) : envelope([]),
		);

		expect(await client.ensureRoute(route)).toBe("created");
		expect(jsonBody(requests[1])).toEqual({
			pattern: "pay.myapp.dev/*",
			script: "senly-app",
		});
	});

	it("leaves a route that already runs the script", async () => {
		const { client, requests } = clientWith(() =>
			envelope([
				{ id: "ro1", pattern: "pay.myapp.dev/*", script: "senly-app" },
			]),
		);

		expect(await client.ensureRoute(route)).toBe("unchanged");
		expect(requests).toHaveLength(1);
	});

	it("points a route that runs another Senly relay at this relay", async () => {
		const { client, requests } = clientWith((request) => {
			if (request.path.endsWith("/scripts/old-relay/settings")) {
				return envelope({
					bindings: [
						{ name: "SENLY_RELAY_HASH", type: "plain_text", text: "h" },
					],
				});
			}
			return request.init?.method === "PUT"
				? envelope({})
				: envelope([
						{ id: "ro1", pattern: "pay.myapp.dev/*", script: "old-relay" },
					]);
		});

		expect(await client.ensureRoute(route)).toBe("updated");
		expect(requests.at(-1)?.path).toContain("/zones/z1/workers/routes/ro1");
	});

	it("refuses a route that runs a Worker that is not a Senly relay", async () => {
		const { client, requests } = clientWith((request) =>
			request.path.endsWith("/scripts/billing-site/settings")
				? envelope({
						bindings: [{ name: "API", type: "plain_text", text: "x" }],
					})
				: envelope([
						{ id: "ro1", pattern: "pay.myapp.dev/*", script: "billing-site" },
					]),
		);

		await expect(client.ensureRoute(route)).rejects.toThrow(
			"runs the Worker billing-site, which is not a Senly relay",
		);
		expect(requests.some((request) => request.init?.method === "PUT")).toBe(
			false,
		);
	});

	it("refuses a route that has no Worker", async () => {
		const { client } = clientWith(() =>
			envelope([{ id: "ro1", pattern: "pay.myapp.dev/*", script: null }]),
		);

		await expect(client.ensureRoute(route)).rejects.toThrow(
			"has no Worker, so it turns Workers off for that hostname",
		);
	});

	it("names the Workers Routes permission when the token cannot write routes", async () => {
		const { client } = clientWith(() =>
			errorEnvelope(403, "Authentication error"),
		);

		await expect(client.ensureRoute(route)).rejects.toThrow(
			'"Workers Routes Write (zone)"',
		);
	});
});
