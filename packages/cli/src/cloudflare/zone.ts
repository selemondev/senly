import * as z from "zod";

import { DeploymentError, type CloudflareApi } from "./api";

const zones = z.array(
	z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]+$/), name: z.string() }),
);
const routes = z.array(z.object({ pattern: z.string() }));
const records = z.array(z.object({ type: z.string() }));

function matches(pattern: string, hostname: string) {
	const host = pattern
		.toLowerCase()
		.replace(/^https?:\/\//, "")
		.split("/")[0];
	if (!host) return false;
	return host.startsWith("*")
		? hostname.endsWith(host.slice(1))
		: hostname === host;
}

export async function studioZone(
	api: CloudflareApi,
	accountId: string,
	hostname: string,
	attached: boolean,
) {
	let zoneId: string | undefined;
	const labels = hostname.split(".");
	while (labels.length >= 2) {
		const name = labels.join(".");
		const batch = await api(
			`/zones?account.id=${encodeURIComponent(accountId)}&name=${name}&status=active`,
		);
		zoneId = zones.parse(batch.result).find((zone) => zone.name === name)?.id;
		if (zoneId) break;
		labels.shift();
	}
	if (!zoneId)
		throw new DeploymentError(
			`No active Cloudflare zone for ${hostname} in this account.`,
		);
	const zone = "/zones/" + zoneId;
	const existing = routes.parse((await api(zone + "/workers/routes")).result);
	if (existing.some((route) => matches(route.pattern, hostname)))
		throw new DeploymentError(
			`An existing Worker route covers ${hostname}. Choose a dedicated Studio hostname.`,
		);
	if (!attached) {
		for (let page = 1; ; page++) {
			const { result, result_info: info } = await api(
				zone + `/dns_records?name.exact=${hostname}&per_page=100&page=${page}`,
			);
			const batch = records.parse(result);
			if (
				batch.some((record) =>
					["A", "AAAA", "CNAME", "NS"].includes(record.type),
				)
			)
				throw new DeploymentError(
					`A DNS record already directs traffic to ${hostname}. Choose a dedicated Studio hostname.`,
				);
			if (info?.page !== undefined && info.page !== page)
				throw new DeploymentError(
					"Cloudflare returned an unexpected DNS page.",
				);
			if (
				info?.total_pages !== undefined
					? page >= info.total_pages
					: batch.length < (info?.per_page ?? 100)
			)
				break;
			if (!batch.length)
				throw new DeploymentError(
					"Cloudflare returned an incomplete DNS listing.",
				);
		}
	}
	return zoneId;
}
