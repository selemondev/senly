import { SenlyPluginError } from "@/core/plugins/errors";

const API_BASE = "https://api.cloudflare.com/client/v4";

export const RELAY_HASH_BINDING = "SENLY_RELAY_HASH";

export const PERMISSIONS = {
	scripts: "Workers Scripts Write (account)",
	routes: "Workers Routes Write (zone)",
	dns: "DNS Write (zone)",
	zones: "Zone Read (zone)",
	tunnels: "Cloudflare Tunnel Read (account)",
} as const;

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

export type CloudflareRoute = {
	id: string;
	pattern: string;
	script?: string | null;
};

type CloudflareErrorBody = { errors?: Array<{ code: number }> };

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

export class CloudflarePermissionError extends SenlyPluginError {
	readonly permission: string;

	constructor(permission: string) {
		super(
			"tunnel",
			{
				code: "TUNNEL_CLOUDFLARE_PERMISSION_MISSING",
				message: `The Cloudflare token in SENLY_TUNNEL_CLOUDFLARE_TOKEN lacks the "${permission}" permission. Add it to the token in the Cloudflare dashboard, then start the app again.`,
			},
			{ statusCode: 502 },
		);
		this.name = "CloudflarePermissionError";
		this.permission = permission;
	}
}

export type RelayUpload = {
	scriptName: string;
	source: string;
	bindings: unknown[];
	hash: string;
};

export type OriginlessRecordOutcome =
	| "created"
	| "migrated"
	| "updated"
	| "unchanged";
export type RouteOutcome = "created" | "updated" | "unchanged";

export type CloudflareClientOptions = {
	accountId: string;
	apiToken: string;
	fetch?: FetchLike;
};

export type CloudflareClient = {
	getRelayHash(scriptName: string, hostname?: string): Promise<string | null>;
	probeScriptsPermission(): Promise<PermissionProbe>;
	probeTunnelsPermission(): Promise<PermissionProbe>;
	assertScriptsWritable(): Promise<void>;
	uploadRelay(upload: RelayUpload): Promise<void>;
	findZone(hostname: string): Promise<CloudflareZone>;
	ensureOriginlessRecord(input: {
		zoneId: string;
		hostname: string;
		tunnelName: string;
	}): Promise<OriginlessRecordOutcome>;
	ensureRoute(input: {
		zoneId: string;
		pattern: string;
		scriptName: string;
	}): Promise<RouteOutcome>;
};

const COMPATIBILITY_DATE = "2025-09-01";
const DURABLE_OBJECT_CLASS = "SenlyRelay";
const ORIGINLESS_AAAA = "100::";
const CFARGOTUNNEL_SUFFIX = ".cfargotunnel.com";
const ADDRESS_RECORD_TYPES: ReadonlySet<string> = new Set([
	"A",
	"AAAA",
	"CNAME",
]);
const ORIGINLESS_AAAA_FORMS: ReadonlySet<string> = new Set([
	"100::",
	"100:0:0:0:0:0:0:0",
]);
const SCRIPT_NOT_FOUND = 10007;
const ZONES_PER_PAGE = 50;

export const RELAY_COMPATIBILITY = {
	date: COMPATIBILITY_DATE,
	flags: ["nodejs_compat", "enable_request_signal"],
	durableObjectClass: DURABLE_OBJECT_CLASS,
} as const;

type RequestInput = Omit<RequestInit, "body" | "headers"> & {
	headers?: Record<string, string>;
	json?: unknown;
	form?: FormData;
	permission?: string;
};

export const createCloudflareClient = (
	options: CloudflareClientOptions,
): CloudflareClient => {
	const doFetch = options.fetch ?? fetch;

	const send = async <T>(
		path: string,
		init: RequestInput = {},
	): Promise<{ status: number; result: T | null }> => {
		const { json, form, permission, ...rest } = init;
		const headers: HeadersInit =
			json === undefined
				? { Authorization: `Bearer ${options.apiToken}`, ...rest.headers }
				: {
						Authorization: `Bearer ${options.apiToken}`,
						"Content-Type": "application/json",
						...rest.headers,
					};
		const response = await doFetch(`${API_BASE}${path}`, {
			...rest,
			headers,
			body: form ?? (json === undefined ? undefined : JSON.stringify(json)),
		});

		let payload: CloudflareEnvelope<T> | null = null;
		try {
			// SAFETY: Cloudflare v4 endpoints return JSON envelopes matching `CloudflareEnvelope<T>`; callers specify `T` per endpoint.
			payload = (await response.json()) as CloudflareEnvelope<T>;
		} catch {}

		if (permission && (response.status === 401 || response.status === 403)) {
			throw new CloudflarePermissionError(permission);
		}
		if (!response.ok || !payload?.success) {
			if (response.status === 404) return { status: 404, result: null };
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
		return { status: response.status, result: payload.result };
	};

	const request = async <T>(path: string, init?: RequestInput): Promise<T> => {
		const { result, status } = await send<T>(path, init);
		if (result === null) {
			throw new CloudflareApiError(
				status,
				[],
				`Cloudflare API error (${status}): not found`,
			);
		}
		return result;
	};

	const scriptPath = (name: string) =>
		`/accounts/${options.accountId}/workers/scripts/${encodeURIComponent(name)}`;

	const getRelayHash = async (
		scriptName: string,
		hostname?: string,
	): Promise<string | null> => {
		const { result, status } = await send<{
			bindings?: Array<{ name: string; type: string; text?: string }>;
		}>(`${scriptPath(scriptName)}/settings`, {
			permission: PERMISSIONS.scripts,
		});
		if (status === 404) return null;
		const binding = (name: string) =>
			result?.bindings?.find(
				(entry) => entry.name === name && entry.type === "plain_text",
			)?.text;
		const hash = binding(RELAY_HASH_BINDING);
		const owner = binding("SENLY_RELAY_HOSTNAME");
		if (hostname && (!hash || (owner && owner !== hostname))) {
			throw new CloudflareApiError(
				409,
				[],
				`The Worker ${scriptName} is not a Senly callback relay for ${hostname}. Choose a different Worker name.`,
			);
		}
		return hash ?? null;
	};

	const probeScriptsPermission = async (): Promise<PermissionProbe> => {
		const probe = `senly-permission-probe-${crypto.randomUUID().slice(0, 8)}`;
		const form = new FormData();
		form.set("settings", JSON.stringify({}));
		const response = await doFetch(`${API_BASE}${scriptPath(probe)}/settings`, {
			method: "PATCH",
			headers: { Authorization: `Bearer ${options.apiToken}` },
			body: form,
		});
		let payload: CloudflareErrorBody | null = null;
		try {
			// SAFETY: Cloudflare v4 error responses return `{ errors?: Array<{ code: number }> }`.
			payload = (await response.json()) as CloudflareErrorBody;
		} catch {}
		if (response.status === 401 || response.status === 403) {
			return {
				status: "missing",
				permission: PERMISSIONS.scripts,
				message: new CloudflarePermissionError(PERMISSIONS.scripts).message,
			};
		}
		if (
			response.status === 404 &&
			payload?.errors?.some((error) => error.code === SCRIPT_NOT_FOUND)
		) {
			return { status: "granted" };
		}
		return {
			status: "unknown",
			httpStatus: response.status,
			message: `Cloudflare answered the permission test with status ${response.status}.`,
		};
	};

	const probeTunnelsPermission = async (): Promise<PermissionProbe> => {
		const response = await doFetch(
			`${API_BASE}/accounts/${options.accountId}/cfd_tunnel?is_deleted=false&per_page=1`,
			{ headers: { Authorization: `Bearer ${options.apiToken}` } },
		);
		await response.body?.cancel();
		if (response.status === 401 || response.status === 403) {
			return {
				status: "missing",
				permission: PERMISSIONS.tunnels,
				message: new CloudflarePermissionError(PERMISSIONS.tunnels).message,
			};
		}
		if (response.ok) return { status: "granted" };
		return {
			status: "unknown",
			httpStatus: response.status,
			message: `Cloudflare answered the permission test with status ${response.status}.`,
		};
	};

	const assertScriptsWritable = async (): Promise<void> => {
		const check = await probeScriptsPermission();
		if (check.status === "missing") {
			throw new CloudflarePermissionError(check.permission);
		}
	};

	const uploadRelay = async (upload: RelayUpload): Promise<void> => {
		const form = new FormData();
		form.set(
			"metadata",
			new Blob(
				[
					JSON.stringify({
						main_module: "worker.js",
						compatibility_date: COMPATIBILITY_DATE,
						compatibility_flags: RELAY_COMPATIBILITY.flags,
						bindings: upload.bindings,
						exports: {
							[DURABLE_OBJECT_CLASS]: {
								type: "durable-object",
								storage: "sqlite",
							},
						},
					}),
				],
				{ type: "application/json" },
			),
		);
		form.set(
			"worker.js",
			new Blob([upload.source], { type: "application/javascript+module" }),
			"worker.js",
		);
		await request(scriptPath(upload.scriptName), {
			method: "PUT",
			form,
			permission: PERMISSIONS.scripts,
		});
	};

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

	const findZone = async (hostname: string): Promise<CloudflareZone> => {
		const zones: CloudflareZone[] = [];
		for (let page = 1; ; page++) {
			const batch = await request<CloudflareZone[]>(
				`/zones?account.id=${options.accountId}&per_page=${ZONES_PER_PAGE}&page=${page}`,
				{ permission: PERMISSIONS.zones },
			);
			zones.push(...batch);
			if (batch.length < ZONES_PER_PAGE) break;
		}
		const zone = matchZone(zones, hostname);
		if (!zone) {
			throw new CloudflareApiError(
				404,
				[],
				`No Cloudflare zone in account ${options.accountId} matches hostname "${hostname}"`,
			);
		}
		return zone;
	};

	const getTunnelName = async (tunnelId: string): Promise<string | null> => {
		const { result } = await send<{ name?: string }>(
			`/accounts/${options.accountId}/cfd_tunnel/${encodeURIComponent(tunnelId)}`,
			{ permission: PERMISSIONS.tunnels },
		);
		return result?.name ?? null;
	};

	const ensureOriginlessRecord = async (input: {
		zoneId: string;
		hostname: string;
		tunnelName: string;
	}): Promise<OriginlessRecordOutcome> => {
		const found = await request<CloudflareDnsRecord[]>(
			`/zones/${input.zoneId}/dns_records?name.exact=${encodeURIComponent(input.hostname)}&per_page=100`,
			{ permission: PERMISSIONS.dns },
		);
		const records = found.filter((record) =>
			ADDRESS_RECORD_TYPES.has(record.type),
		);
		const desired = {
			type: "AAAA",
			name: input.hostname,
			content: ORIGINLESS_AAAA,
			proxied: true,
		};
		const overwrite = (record: CloudflareDnsRecord) =>
			request(`/zones/${input.zoneId}/dns_records/${record.id}`, {
				method: "PUT",
				json: desired,
				permission: PERMISSIONS.dns,
			});

		const [record] = records;
		if (!record) {
			await request(`/zones/${input.zoneId}/dns_records`, {
				method: "POST",
				json: desired,
				permission: PERMISSIONS.dns,
			});
			return "created";
		}

		if (records.length === 1) {
			if (record.type === "AAAA" && ORIGINLESS_AAAA_FORMS.has(record.content)) {
				if (record.proxied) return "unchanged";
				await overwrite(record);
				return "updated";
			}
			if (
				record.type === "CNAME" &&
				record.content.endsWith(CFARGOTUNNEL_SUFFIX)
			) {
				const tunnelId = record.content.slice(0, -CFARGOTUNNEL_SUFFIX.length);
				const name = await getTunnelName(tunnelId);
				if (name === input.tunnelName) {
					await overwrite(record);
					return "migrated";
				}
				throw new CloudflareApiError(
					409,
					[],
					name === null
						? `The CNAME record for ${input.hostname} points to the tunnel ${tunnelId}, which this Cloudflare account does not list. Senly does not take over the record. Remove it in the Cloudflare dashboard, then start the app again.`
						: `The CNAME record for ${input.hostname} points to the tunnel ${name}, which Senly did not create. Senly does not take over the record. Remove it in the Cloudflare dashboard, then start the app again.`,
				);
			}
		}

		const described = records
			.map((entry) => `${entry.type} ${entry.content}`)
			.join(", ");
		throw new CloudflareApiError(
			409,
			[],
			`The hostname ${input.hostname} already has this DNS record: ${described}. Senly takes over only a missing record, an AAAA record for 100::, or a CNAME to a tunnel that Senly created. Remove the record in the Cloudflare dashboard or choose another hostname in SENLY_TUNNEL_CLOUDFLARE_HOSTNAME, then start the app again.`,
		);
	};

	const ensureRoute = async (input: {
		zoneId: string;
		pattern: string;
		scriptName: string;
	}): Promise<RouteOutcome> => {
		const routes = await request<CloudflareRoute[]>(
			`/zones/${input.zoneId}/workers/routes`,
			{ permission: PERMISSIONS.routes },
		);
		const existing = routes.find((route) => route.pattern === input.pattern);
		const body = { pattern: input.pattern, script: input.scriptName };

		if (!existing) {
			await request(`/zones/${input.zoneId}/workers/routes`, {
				method: "POST",
				json: body,
				permission: PERMISSIONS.routes,
			});
			return "created";
		}
		if (existing.script === input.scriptName) return "unchanged";
		if (!existing.script) {
			throw new CloudflareApiError(
				409,
				[],
				`The route ${input.pattern} has no Worker, so it turns Workers off for that hostname. Senly does not take over this route. Remove the route in the Cloudflare dashboard, then start the app again.`,
			);
		}
		if ((await getRelayHash(existing.script)) === null) {
			throw new CloudflareApiError(
				409,
				[],
				`The route ${input.pattern} runs the Worker ${existing.script}, which is not a Senly relay. Senly does not take over this route. Remove the route or choose another hostname in SENLY_TUNNEL_CLOUDFLARE_HOSTNAME, then start the app again.`,
			);
		}
		await request(`/zones/${input.zoneId}/workers/routes/${existing.id}`, {
			method: "PUT",
			json: body,
			permission: PERMISSIONS.routes,
		});
		return "updated";
	};

	return {
		getRelayHash,
		assertScriptsWritable,
		probeScriptsPermission,
		probeTunnelsPermission,
		uploadRelay,
		findZone,
		ensureOriginlessRecord,
		ensureRoute,
	};
};

export type PermissionProbe =
	| { status: "granted" }
	| { status: "missing"; permission: string; message: string }
	| { status: "unknown"; httpStatus: number; message: string };

export type TunnelPermissionCheck =
	| { status: "granted" }
	| { status: "missing"; permissions: string[]; message: string }
	| { status: "unknown"; httpStatus: number; message: string };

/** Tells whether the token can upload Workers scripts and read tunnels, without changing anything in the account. */
export const checkTunnelPermission = async (
	options: CloudflareClientOptions,
): Promise<TunnelPermissionCheck> => {
	try {
		const client = createCloudflareClient(options);
		const probes = [
			await client.probeScriptsPermission(),
			await client.probeTunnelsPermission(),
		];
		const missing = probes.flatMap((probe) =>
			probe.status === "missing" ? [probe] : [],
		);
		if (missing.length > 0) {
			return {
				status: "missing",
				permissions: missing.map((probe) => probe.permission),
				message: missing.map((probe) => probe.message).join(" "),
			};
		}
		const unknown = probes.find((probe) => probe.status === "unknown");
		return unknown?.status === "unknown" ? unknown : { status: "granted" };
	} catch (error) {
		return {
			status: "unknown",
			httpStatus: 0,
			message: error instanceof Error ? error.message : String(error),
		};
	}
};
