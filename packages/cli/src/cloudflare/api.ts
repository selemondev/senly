import * as z from "zod";

import { CliError } from "../core/errors";

export class DeploymentError extends CliError {
	constructor(message: string) {
		super({ reason: "tunnel_error", message });
	}
}

export type Credentials = {
	accountId: string;
	apiToken: string;
	fetch?: (url: string, init: RequestInit) => Promise<Response>;
};

const envelope = z.object({
	success: z.literal(true),
	result: z.unknown(),
	result_info: z
		.object({
			total_pages: z.int().nonnegative().optional(),
			page: z.int().positive().optional(),
			per_page: z.int().positive().optional(),
			total_count: z.int().nonnegative().optional(),
		})
		.optional(),
});

export class CloudflareError extends DeploymentError {
	constructor(
		readonly status: number,
		path: string,
	) {
		super(
			`Cloudflare rejected ${path.split("?")[0]} (HTTP ${status}). Check the account, API token and permissions.`,
		);
	}
}

export const cloudflareApi =
	({ accountId, apiToken, fetch: send = fetch }: Credentials) =>
	async (path: string, init: RequestInit = {}, token = apiToken) => {
		const headers = new Headers(init.headers);
		headers.set("authorization", "Bearer " + token);
		if (init.body && !(init.body instanceof FormData))
			headers.set("content-type", "application/json");
		const base = path.startsWith("/zones")
			? ""
			: "/accounts/" + encodeURIComponent(accountId);
		const response = await send(
			"https://api.cloudflare.com/client/v4" + base + path,
			{
				...init,
				headers,
				redirect: "error",
				signal: init.signal ?? AbortSignal.timeout(60000),
			},
		);
		if (!response.ok) throw new CloudflareError(response.status, path);
		const parsed = envelope.safeParse(await response.json().catch(() => null));
		if (!parsed.success) throw new CloudflareError(response.status, path);
		return parsed.data;
	};
export type CloudflareApi = ReturnType<typeof cloudflareApi>;
