import { describe, expect, it } from "vitest";

import type {
	CloudflareClient,
	RelayUpload,
} from "@/core/plugins/tunnel/cloudflare";
import { CloudflarePermissionError } from "@/core/plugins/tunnel/cloudflare";
import {
	deriveRelayKey,
	deriveStudioRelayKey,
	provisionRelay,
	relayHash,
} from "@/core/plugins/tunnel/reconcile";
const policy = {
	path: "/api/senly/payments/events",
	kind: "event" as const,
	relay: {
		delivery: "queue" as const,
		allowedIps: ["192.0.2.3"],
		responseBody: '{"received":true}',
	},
};
const callbacks = [policy];

const config = {
	accountId: "acct1",
	apiToken: "tok",
	hostname: "pay.myapp.dev",
	workerName: "senly-my-app",
	tunnelName: "senly-my-app",
};

const fakeClient = (
	state: {
		deployedHash?: string | null;
		record?: "created" | "migrated" | "updated" | "unchanged";
		probe?: () => Promise<void>;
	} = {},
) => {
	const calls: string[] = [];
	const uploads: RelayUpload[] = [];
	const client: CloudflareClient = {
		probeScriptsPermission: async () => ({ status: "granted" }),
		probeTunnelsPermission: async () => ({ status: "granted" }),
		assertScriptsWritable: async () => {
			calls.push("probe");
			await state.probe?.();
		},
		findZone: async () => {
			calls.push("zone");
			return { id: "z1", name: "myapp.dev" };
		},
		getRelayHash: async () => {
			calls.push("hash");
			return state.deployedHash ?? null;
		},
		uploadRelay: async (upload) => {
			calls.push("upload");
			uploads.push(upload);
		},
		ensureOriginlessRecord: async () => {
			calls.push("record");
			return state.record ?? "created";
		},
		ensureRoute: async () => {
			calls.push("route");
			return "created";
		},
	};
	return { client, calls, uploads };
};

describe("provisionRelay", () => {
	it("checks permissions, then uploads the Worker, then points DNS and the route at it", async () => {
		const { client, calls, uploads } = fakeClient({ record: "migrated" });

		const result = await provisionRelay({
			config,
			callbacks,
			client,
			source: "export default {};",
		});

		expect(calls).toEqual([
			"probe",
			"zone",
			"hash",
			"upload",
			"record",
			"route",
		]);
		expect(result).toMatchObject({
			url: "https://pay.myapp.dev",
			hostname: "pay.myapp.dev",
			workerName: "senly-my-app",
			uploaded: true,
			record: "migrated",
			route: "created",
		});
		const [upload] = uploads;
		expect(upload?.scriptName).toBe("senly-my-app");
		expect(upload?.source).toBe("export default {};");
		// SAFETY: upload.bindings is an array of worker binding objects emitted by reconcile.
		const rawBindings = (upload?.bindings ?? []) as Array<{
			name: string;
			text?: string;
		}>;
		const bindings = Object.fromEntries(
			rawBindings.map((binding) => [binding.name, binding]),
		);
		expect(bindings.RELAY).toMatchObject({
			type: "durable_object_namespace",
			class_name: "SenlyRelay",
		});
		expect(JSON.parse(bindings.CALLBACKS?.text ?? "")).toEqual(callbacks);
		expect(bindings.EXPOSE).toMatchObject({ text: "callbacks" });
		expect(bindings.RELAY_KEY).toMatchObject({
			type: "secret_text",
			text: deriveRelayKey("tok"),
		});
		expect(bindings.SENLY_RELAY_HASH?.text).toBe(upload?.hash);
		expect(result.relayKey).toBe(deriveRelayKey("tok"));
	});

	it("uploads again only when the script hash changes", async () => {
		const source = "export default {};";
		const first = fakeClient();
		await provisionRelay({
			config,
			callbacks,
			client: first.client,
			source,
		});
		const deployed = first.uploads[0]?.hash;

		const same = fakeClient({ deployedHash: deployed });
		const unchanged = await provisionRelay({
			config,
			callbacks,
			client: same.client,
			source,
		});
		expect(unchanged.uploaded).toBe(false);
		expect(same.calls).not.toContain("upload");
		expect(same.calls).toContain("route");

		const edited = fakeClient({ deployedHash: deployed });
		await provisionRelay({
			config,
			callbacks,
			client: edited.client,
			source: "export default { changed: true };",
		});
		expect(edited.calls).toContain("upload");

		const moved = fakeClient({ deployedHash: deployed });
		await provisionRelay({
			config,
			callbacks: [{ ...policy, path: "/billing/payments/events" }],
			client: moved.client,
			source,
		});
		expect(moved.calls).toContain("upload");

		const rekeyed = fakeClient({ deployedHash: deployed });
		await provisionRelay({
			config: { ...config, apiToken: "other-token" },
			callbacks,
			client: rekeyed.client,
			source,
		});
		expect(rekeyed.calls).toContain("upload");
	});

	it("keeps deployment credentials out of the connector and rotates independently", async () => {
		const first = fakeClient();
		const relayKey = deriveRelayKey("connector-only");
		const deployed = await provisionRelay({
			client: first.client,
			config: { ...config, relayKey },
			callbacks,
		});
		expect(deployed.relayKey).toBe(relayKey);
		expect(first.uploads[0]?.bindings).toContainEqual({
			type: "secret_text",
			name: "RELAY_KEY",
			text: relayKey,
		});
		const again = fakeClient({ deployedHash: first.uploads[0]?.hash });
		const renewed = await provisionRelay({
			client: again.client,
			config: { ...config, apiToken: "rotated", relayKey },
			callbacks,
		});
		expect(renewed.uploaded).toBe(false);
		const replaced = await provisionRelay({
			client: again.client,
			config: { ...config, relayKey: deriveRelayKey("new-key") },
			callbacks,
		});
		expect(replaced.uploaded).toBe(true);
	});

	it("stops before any change when the token cannot write Workers Scripts", async () => {
		const { client, calls } = fakeClient({
			probe: async () => {
				throw new CloudflarePermissionError("Workers Scripts Write (account)");
			},
		});

		await expect(
			provisionRelay({ config, callbacks, client, source: "x" }),
		).rejects.toThrow('lacks the "Workers Scripts Write (account)" permission');
		expect(calls).toEqual(["probe"]);
	});
});

describe("relay values", () => {
	it("isolates Studio credentials by hostname, owner and project while accepting equivalent addresses", () => {
		const source = {
			hostname: "studio.example.com",
			owner: "owner@example.com",
			appName: "Store",
			key: Buffer.alloc(32, 7).toString("base64url"),
		};
		const key = deriveStudioRelayKey(source);
		expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(key).not.toBe(source.key);
		expect(
			deriveStudioRelayKey({
				...source,
				hostname: "STUDIO.Example.com",
				owner: " Owner@Example.com ",
			}),
		).toBe(key);
		for (const change of [
			{ hostname: "other.example.com" },
			{ owner: "other@example.com" },
			{ appName: "Other" },
			{ key: Buffer.alloc(32, 8).toString("base64url") },
		]) {
			expect(deriveStudioRelayKey({ ...source, ...change })).not.toBe(key);
		}
		expect(() => deriveStudioRelayKey({ ...source, key: "invalid" })).toThrow(
			"32 random bytes",
		);
	});

	it.each(
		[
			[policy, policy],
			[{ ...policy, relay: { ...policy.relay, allowedIps: [] } }],
			[{ ...policy, relay: { ...policy.relay, allowedIps: ["not-an-ip"] } }],
			[{ ...policy, path: "/billing/%2e%2e/page" }],
		].map((callbacks) => ({ callbacks })),
	)(
		"rejects invalid callback policies before contacting Cloudflare: $callbacks",
		async ({ callbacks }) => {
			const { client, calls } = fakeClient();
			await expect(
				provisionRelay({ config, callbacks, client }),
			).rejects.toThrow();
			expect(calls).toEqual([]);
		},
	);

	it("derives one stable key per token", () => {
		expect(deriveRelayKey("tok")).toBe(deriveRelayKey("tok"));
		expect(deriveRelayKey("tok")).not.toBe(deriveRelayKey("tok2"));
		expect(Buffer.from(deriveRelayKey("tok"), "base64url")).toHaveLength(32);
	});

	it("hashes every input", () => {
		const base = {
			source: "s",
			callbacks,
			hostname: "pay.example.com",
			key: "k",
		};
		const hash = relayHash(base);

		expect(relayHash(base)).toBe(hash);
		expect(relayHash({ ...base, source: "t" })).not.toBe(hash);
		expect(
			relayHash({ ...base, callbacks: [{ ...policy, path: "/b" }] }),
		).not.toBe(hash);
		expect(
			relayHash({
				...base,
				callbacks: [
					{ ...policy, relay: { ...policy.relay, allowedIps: ["192.0.2.4"] } },
				],
			}),
		).not.toBe(hash);
		expect(
			relayHash({
				...base,
				callbacks: [
					{ ...policy, relay: { ...policy.relay, responseBody: "{}" } },
				],
			}),
		).not.toBe(hash);
		expect(relayHash({ ...base, hostname: "other.example.com" })).not.toBe(
			hash,
		);
		expect(relayHash({ ...base, key: "j" })).not.toBe(hash);
	});
});
