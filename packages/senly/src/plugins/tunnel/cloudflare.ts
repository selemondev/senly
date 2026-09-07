import { SenlyPluginError } from "@/core/plugins/errors";

/**
 * Minimal Cloudflare API client for tunnel provisioning. Deliberately small:
 * find-or-create a named tunnel, fetch its connector token, and ensure the
 * DNS CNAME that pins the public hostname to the tunnel. Cloudflare is the
 * source of truth — nothing is cached locally.
 *
 * API reference: https://developers.cloudflare.com/api-next/resources/
 */

const API_BASE = "https://api.cloudflare.com/client/v4";

export type CloudflareTunnel = {
	id: string;
	name: string;
	status: string;
};

export type CloudflareZone = {
	id: string;
	name: string;
};

export type CloudflareDnsRecord = {
	id: string;
	type: string;
	name: string;
	content: string;
	proxied?: boolean;
};

type CloudflareEnvelope<T> = {
	success: boolean;
	result: T;
	errors: Array<{ code: number; message: string }>;
};

export type FetchLike = (
	input: string,
	init?: RequestInit,
) => Promise<Response>;

export const isCloudflareApiError = (
	value: unknown,
): value is CloudflareApiError => value instanceof CloudflareApiError;

export class CloudflareApiError extends SenlyPluginError {
	readonly status: number;
	readonly cfErrors: Array<{ code: number; message: string }>;

	constructor(
		status: number,
		cfErrors: Array<{ code: number; message: string }>,
		message?: string,
	) {
		const detail = cfErrors.map((error) => error.message).join("; ");
		super(
			"tunnel",
			{
				code: "TUNNEL_CLOUDFLARE_API_ERROR",
				message: message ?? `Cloudflare API error: ${detail}`,
			},
			{ statusCode: 502 },
		);
		this.name = "CloudflareApiError";
		this.status = status;
		this.cfErrors = cfErrors;
	}
}

export type CloudflareClientOptions = {
	accountId: string;
	apiToken: string;
	/** Injectable for tests; defaults to global `fetch`. */
	fetch?: FetchLike;
};

export type CloudflareClient = {
	findTunnelByName(name: string): Promise<CloudflareTunnel | null>;
	createTunnel(name: string): Promise<CloudflareTunnel>;
	getTunnelToken(tunnelId: string): Promise<string>;
	listAccountZones(): Promise<CloudflareZone[]>;
	ensureCname(input: {
		hostname: string;
		tunnelId: string;
	}): Promise<{ created: boolean; updated: boolean }>;
};

export const createCloudflareClient = (
	options: CloudflareClientOptions,
): CloudflareClient => {
	const doFetch = options.fetch ?? fetch;

	const request = async <T>(
		path: string,
		init?: RequestInit & { json?: unknown },
	): Promise<T> => {
		const { json, ...rest } = init ?? {};
		const response = await doFetch(`${API_BASE}${path}`, {
			...rest,
			headers: {
				Authorization: `Bearer ${options.apiToken}`,
				"Content-Type": "application/json",
				...(rest.headers ?? {}),
			},
			body: json !== undefined ? JSON.stringify(json) : rest.body,
		});

		let payload: CloudflareEnvelope<T> | null = null;
		try {
			payload = (await response.json()) as CloudflareEnvelope<T>;
		} catch {
			// Non-JSON body — fall through to the status check below.
		}

		if (!response.ok || !payload?.success) {
			throw new CloudflareApiError(
				response.status,
				payload?.errors ?? [],
				payload?.errors?.length
					? `Cloudflare API error (${response.status}): ${payload.errors
							.map((error) => error.message)
							.join("; ")}`
					: `Cloudflare API error (${response.status})`,
			);
		}

		return payload.result;
	};

	const findTunnelByName = async (
		name: string,
	): Promise<CloudflareTunnel | null> => {
		const tunnels = await request<CloudflareTunnel[]>(
			`/accounts/${options.accountId}/cfd_tunnel?name=${encodeURIComponent(name)}&is_deleted=false`,
		);
		return tunnels[0] ?? null;
	};

	const createTunnel = async (name: string): Promise<CloudflareTunnel> =>
		request<CloudflareTunnel>(`/accounts/${options.accountId}/cfd_tunnel`, {
			method: "POST",
			json: { name, config_src: "token" },
		});

	const getTunnelToken = async (tunnelId: string): Promise<string> => {
		const result = await request<string>(
			`/accounts/${options.accountId}/cfd_tunnel/${tunnelId}/token`,
		);
		return result;
	};

	const listAccountZones = async (): Promise<CloudflareZone[]> =>
		request<CloudflareZone[]>(
			`/zones?account.id=${options.accountId}&per_page=50`,
		);

	/**
	 * Pick the zone whose name is the longest suffix of `hostname`
	 * (`senly.app.myapp.dev` matches `myapp.dev` over `app.myapp.dev`'s
	 * parent — longest suffix wins).
	 */
	const matchZone = (
		zones: CloudflareZone[],
		hostname: string,
	): CloudflareZone | null => {
		const candidates = zones
			.filter(
				(zone) => hostname === zone.name || hostname.endsWith(`.${zone.name}`),
			)
			.sort((first, second) => second.name.length - first.name.length);
		return candidates[0] ?? null;
	};

	const listCnameRecords = async (
		zoneId: string,
		hostname: string,
	): Promise<CloudflareDnsRecord[]> =>
		request<CloudflareDnsRecord[]>(
			`/zones/${zoneId}/dns_records?type=CNAME&name=${encodeURIComponent(hostname)}&per_page=1`,
		);

	const ensureCname = async (input: {
		hostname: string;
		tunnelId: string;
	}): Promise<{ created: boolean; updated: boolean }> => {
		const zones = await listAccountZones();
		const zone = matchZone(zones, input.hostname);
		if (!zone) {
			throw new CloudflareApiError(
				404,
				[],
				`No Cloudflare zone in account ${options.accountId} matches hostname "${input.hostname}"`,
			);
		}

		const target = `${input.tunnelId}.cfargotunnel.com`;
		const existing = await listCnameRecords(zone.id, input.hostname);
		const record = existing[0];

		if (record?.content === target && record.proxied) {
			return { created: false, updated: false };
		}

		if (!record) {
			await request(`/zones/${zone.id}/dns_records`, {
				method: "POST",
				json: {
					type: "CNAME",
					name: input.hostname,
					content: target,
					proxied: true,
				},
			});
			return { created: true, updated: false };
		}

		await request(`/zones/${zone.id}/dns_records/${record.id}`, {
			method: "PUT",
			json: {
				type: "CNAME",
				name: input.hostname,
				content: target,
				proxied: true,
			},
		});
		return { created: false, updated: true };
	};

	return {
		findTunnelByName,
		createTunnel,
		getTunnelToken,
		listAccountZones,
		ensureCname,
	};
};
