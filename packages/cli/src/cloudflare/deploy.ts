import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
	deriveStudioRelayKey,
	type RelayCallback,
	relayCompatibility,
	sharedRelayTarget,
	studioRelaySource,
	studioWorkerName,
} from "@senly/core/plugins";
import * as z from "zod";

import { ensureStudioAccess } from "./access";
import {
	type CloudflareApi,
	CloudflareError,
	type Credentials,
	cloudflareApi,
	DeploymentError,
} from "./api";
import { studioAssets, uploadAssets } from "./assets";
import { studioZone } from "./zone";

export type StudioTarget = { hostname: string; appName: string } & (
	| { mode: "development"; callbacks?: readonly RelayCallback[] }
	| { mode: "production"; owner: string; key: string }
);

function hash(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

export { studioWorkerName };

const settings = z.object({
	bindings: z.array(
		z.object({ name: z.string(), text: z.string().optional() }),
	),
});

async function readWorker(api: CloudflareApi, script: string) {
	try {
		const { bindings } = settings.parse(
			(await api(script + "/settings")).result,
		);
		return new Map(bindings.map((b) => [b.name, b.text]));
	} catch (error) {
		if (error instanceof CloudflareError && error.status === 404) return null;
		throw error;
	}
}

const domainSchema = z.object({
	hostname: z.string(),
	service: z.string(),
	enabled: z.boolean().optional(),
	previews_enabled: z.boolean().optional(),
});

export async function inspectStudio(
	api: CloudflareApi,
	target: { hostname: string; appName: string },
) {
	const { hostname, appName } = target;
	const workerName = studioWorkerName(hostname);
	const script = "/workers/scripts/" + workerName;
	const [worker, domains] = await Promise.all([
		readWorker(api, script),
		api("/workers/domains?hostname=" + encodeURIComponent(hostname)),
	]);
	if (
		worker &&
		(worker.get("STUDIO_HOST") !== hostname ||
			worker.get("SENLY_PROJECT") !== hash(appName))
	)
		throw new DeploymentError(
			`Worker ${workerName} belongs to another project. Choose a different Studio hostname.`,
		);
	const domain = z
		.array(domainSchema)
		.parse(domains.result)
		.find((d) => d.hostname === hostname);
	if (
		domain &&
		(domain.service !== workerName || !worker || domain.previews_enabled)
	)
		throw new DeploymentError(
			`Cloudflare already uses ${hostname} for another deployment or preview.`,
		);
	return {
		worker,
		script,
		workerName,
		attached: !!domain && domain.enabled !== false,
	};
}

export async function deployStudio(
	credentials: Credentials,
	target: StudioTarget,
	cwd: string,
	workerPath = join(
		dirname(fileURLToPath(import.meta.url)),
		import.meta.url.endsWith(".ts") ? "../../dist" : ".",
		"studio-worker.mjs",
	),
) {
	const api = cloudflareApi(credentials);
	const { hostname, mode } = target;
	const { worker, script, workerName, attached } = await inspectStudio(
		api,
		target,
	);
	if (
		worker &&
		worker.get("STUDIO_MODE") !== mode &&
		!(mode === "production" && worker.get("STUDIO_MODE") === "development")
	)
		throw new DeploymentError(
			"Choose a separate development hostname. Production Studio requires owner sign-in.",
		);
	if (
		mode === "production" &&
		worker?.get("STUDIO_OWNER") &&
		worker.get("STUDIO_OWNER") !== target.owner
	)
		throw new DeploymentError(
			"The configured owner does not match the deployed Studio owner.",
		);
	const zoneId = await studioZone(
		api,
		credentials.accountId,
		hostname,
		attached,
	);
	const [assets, gateway] = await Promise.all([
		studioAssets(cwd, mode === "production"),
		readFile(workerPath, "utf8").catch(() => {
			throw new DeploymentError(
				"The Studio Worker bundle is missing. Reinstall or rebuild @senly/cli.",
			);
		}),
	]);
	const vars = {
		SENLY_PROJECT: hash(target.appName),
		STUDIO_MODE: mode,
		STUDIO_HOST: hostname,
	};
	const modules = new Map<string, string>(
		Object.entries({ "gateway.mjs": gateway }),
	);
	let relayKey: string | undefined;
	if (target.mode === "development" && target.callbacks) {
		for (const { path } of target.callbacks) {
			if (
				path.startsWith("/api/studio/") ||
				path.startsWith("/__senly/") ||
				path.startsWith("/assets/") ||
				path.startsWith("/reference/") ||
				path === "/"
			)
				throw new DeploymentError(
					`The callback path ${path} conflicts with Studio. Choose another billing path.`,
				);
		}
		relayKey = sharedRelayTarget(
			target.appName,
			hostname,
			credentials.apiToken,
		).relayKey;
		Object.assign(vars, {
			EXPOSE: "callbacks",
			CALLBACKS: JSON.stringify(target.callbacks),
		});
	}
	if (target.mode === "production") {
		relayKey = deriveStudioRelayKey(target);
		const { issuer, aud } = await ensureStudioAccess({
			...credentials,
			hostname,
			owner: target.owner,
		});
		Object.assign(vars, {
			STUDIO_OWNER: target.owner,
			ACCESS_AUD: aud,
			ACCESS_ISSUER: issuer,
			EXPOSE: "studio",
			CALLBACKS: "[]",
		});
	}
	if (relayKey) {
		modules.set("relay.mjs", studioRelaySource);
		modules.set(
			"main.mjs",
			'export {default} from "./gateway.mjs"; export {SenlyRelay} from "./relay.mjs";',
		);
	}
	const release = hash(
		JSON.stringify([
			[...modules],
			assets.manifest,
			vars,
			relayKey,
			relayCompatibility,
		]),
	);
	const uploaded = worker?.get("SENLY_RELEASE") !== release;
	if (uploaded) {
		const jwt = await uploadAssets(api, script, assets);
		const form = new FormData();
		const metadata = {
			main_module: relayKey ? "main.mjs" : "gateway.mjs",
			compatibility_date: relayCompatibility.date,
			compatibility_flags: relayCompatibility.flags,
			assets: {
				jwt,
				config: {
					run_worker_first: true,
					html_handling: "auto-trailing-slash",
					not_found_handling: "single-page-application",
				},
			},
			...(relayKey && {
				exports: { SenlyRelay: { type: "durable-object", storage: "sqlite" } },
			}),
			bindings: [
				{ type: "assets", name: "ASSETS" },
				...Object.entries({ ...vars, SENLY_RELEASE: release }).map(
					([name, text]) => ({ type: "plain_text", name, text }),
				),
				...(relayKey
					? [
							{
								type: "durable_object_namespace",
								name: "RELAY",
								class_name: "SenlyRelay",
							},
							{ type: "secret_text", name: "RELAY_KEY", text: relayKey },
						]
					: []),
			],
		};
		form.set(
			"metadata",
			new Blob([JSON.stringify(metadata)], { type: "application/json" }),
		);
		for (const [name, source] of modules)
			form.set(
				name,
				new Blob([source], { type: "application/javascript+module" }),
				name,
			);
		await api(script, { method: "PUT", body: form });
	}
	await api(script + "/subdomain", {
		method: "POST",
		headers: { "Cloudflare-Workers-Script-Api-Date": "2025-08-01" },
		body: JSON.stringify({ enabled: false, previews_enabled: false }),
	});
	if (!attached)
		await api(script + "/domains/records", {
			method: "PUT",
			body: JSON.stringify({
				override_scope: false,
				override_existing_origin: false,
				override_existing_dns_record: false,
				origins: [
					{ hostname, zone_id: zoneId, enabled: true, previews_enabled: false },
				],
			}),
		});
	return { url: "https://" + hostname, workerName, uploaded };
}
