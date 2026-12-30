import { isIP } from "node:net";

import * as z from "zod";

import {
	cloudflareApi,
	CloudflareError,
	DeploymentError,
	type CloudflareApi,
	type Credentials,
} from "./api";

type AccessOptions = Credentials & {
	hostname: string;
	owner: string;
};

const identifier = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const relayPath = "/__senly/relay";
const application = z.object({
	id: identifier,
	name: z.string().optional(),
	domain: z.string().nullish(),
	self_hosted_domains: z.array(z.string()).nullish(),
	destinations: z.array(z.object({ uri: z.string().nullish() })).nullish(),
});

function coversHost(app: z.infer<typeof application>, hostname: string) {
	const domains = [
		app.domain,
		...(app.self_hosted_domains ?? []),
		...(app.destinations ?? []).map((destination) => destination.uri),
	];
	const parts = hostname.split(".");
	return domains.some((uri) => {
		const domain = uri?.split("/", 1)[0]?.toLowerCase();
		if (!domain) return false;
		const labels = domain.split(".");
		return (
			labels.length === parts.length &&
			labels.every((label, index) => label === "*" || label === parts[index])
		);
	});
}

async function list<T extends { id: string }>(
	request: CloudflareApi,
	path: string,
	schema: z.ZodType<T>,
) {
	const items = new Map<string, T>();
	const perPage = 100;
	for (let page = 1; ; page++) {
		const { result, result_info: info } = await request(
			`${path}?page=${page}&per_page=${perPage}`,
		);
		const rows = z.array(schema).safeParse(result);
		if (!rows.success || (info?.page !== undefined && info.page !== page))
			throw new DeploymentError("Cloudflare Access returned an invalid page.");
		for (const row of rows.data) {
			if (items.has(row.id))
				throw new DeploymentError(
					"Cloudflare Access repeated a result. Run deployment again.",
				);
			items.set(row.id, row);
		}
		const complete =
			info?.total_pages !== undefined
				? page >= info.total_pages
				: info?.total_count !== undefined
					? items.size >= info.total_count
					: rows.data.length < (info?.per_page ?? perPage);
		if (
			complete &&
			(info?.total_count === undefined || info.total_count === items.size)
		)
			return [...items.values()];
		if (!rows.data.length || complete)
			throw new DeploymentError(
				"Cloudflare Access returned an incomplete list.",
			);
	}
}

async function teamLogin(request: CloudflareApi) {
	let result: unknown;
	try {
		({ result } = await request("/access/organizations"));
	} catch (error) {
		if (error instanceof CloudflareError && error.status === 404)
			throw new DeploymentError(
				"Create a Cloudflare Zero Trust organization before deploying Studio.",
			);
		throw error;
	}
	const organization = z
		.object({
			auth_domain: z
				.string()
				.regex(/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/),
		})
		.safeParse(result);
	if (!organization.success)
		throw new DeploymentError(
			"Set up the team domain for this Cloudflare Zero Trust organization.",
		);
	const providers = await list(
		request,
		"/access/identity_providers",
		z.object({ id: identifier, type: z.string() }),
	);
	const otp = providers.find(({ type }) => type === "onetimepin");
	if (!otp)
		throw new DeploymentError(
			"Enable One-time PIN under Integrations > Identity providers in Cloudflare Zero Trust.",
		);
	return { issuer: `https://${organization.data.auth_domain}`, otp: otp.id };
}

function studioApp(name: string, hostname: string, owner: string, otp: string) {
	return {
		name,
		type: "self_hosted",
		domain: hostname,
		destinations: [
			{
				type: "public",
				uri: hostname,
				overrides: [{ behavior: "public", path_pattern: relayPath }],
			},
		],
		allowed_idps: [otp],
		allow_authenticate_via_warp: false,
		options_preflight_bypass: false,
		http_only_cookie_attribute: true,
		session_duration: "8h",
		policies: [
			{
				name: "Studio owner",
				decision: "allow",
				include: [{ email: { email: owner } }],
			},
		],
	};
}

export async function ensureStudioAccess(
	options: AccessOptions,
): Promise<{ aud: string; issuer: string }> {
	const { accountId, apiToken } = options;
	const hostname = options.hostname.toLowerCase();
	const owner = options.owner.toLowerCase();
	if (!identifier.safeParse(accountId).success || !apiToken.trim())
		throw new DeploymentError("Set the Cloudflare account ID and API token.");
	if (
		!z.hostname().safeParse(hostname).success ||
		!hostname.includes(".") ||
		isIP(hostname) ||
		URL.parse("https://" + hostname)?.hostname !== hostname ||
		!z.email().safeParse(owner).success
	) {
		throw new DeploymentError(
			"Set a valid Studio hostname and owner email before deploying.",
		);
	}
	const request = cloudflareApi(options);
	const { issuer, otp } = await teamLogin(request);
	const name = `Senly Studio (${hostname})`;
	const apps = (await list(request, "/access/apps", application)).filter(
		(app) => app.name === name || coversHost(app, hostname),
	);
	const [existing] = apps;
	if (apps.length > 1 || (existing && existing.name !== name))
		throw new DeploymentError(
			`Another Cloudflare Access application covers ${hostname}. Use a dedicated hostname for Studio.`,
		);

	let appId = existing?.id;
	if (!appId) {
		const { result } = await request("/access/apps", {
			method: "POST",
			body: JSON.stringify(studioApp(name, hostname, owner, otp)),
		});
		appId = application.safeParse(result).data?.id;
		if (!appId)
			throw new DeploymentError(
				"Cloudflare Access did not return the Studio application ID.",
			);
	}
	const app = z
		.object({
			name: z.literal(name),
			id: z.literal(appId),
			type: z.literal("self_hosted"),
			domain: z.literal(hostname),
			aud: identifier,
			destinations: z.tuple([
				z.object({
					type: z.literal("public"),
					uri: z.literal(hostname),
					overrides: z.tuple([
						z.object({
							behavior: z.literal("public"),
							path_pattern: z.literal(relayPath),
						}),
					]),
				}),
			]),
			allowed_idps: z.tuple([z.literal(otp)]),
			allow_authenticate_via_warp: z.literal(false).optional(),
			options_preflight_bypass: z.literal(false).optional(),
			policies: z.tuple([
				z.object({
					decision: z.literal("allow"),
					include: z.tuple([
						z.strictObject({ email: z.object({ email: z.literal(owner) }) }),
					]),
					exclude: z.tuple([]).nullish(),
					require: z.tuple([]).nullish(),
				}),
			]),
		})
		.safeParse((await request(`/access/apps/${appId}`)).result);
	if (!app.success)
		throw new DeploymentError(
			`The Cloudflare Access settings for ${hostname} do not match the Studio owner, login method or relay path. Review the application in Zero Trust.`,
		);
	return { aud: app.data.aud, issuer };
}
