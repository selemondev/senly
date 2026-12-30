import * as z from "zod";

import { StudioEnvironmentError } from "./handshake";
import { DEFAULT_STUDIO_HOST } from "./security";

export type StudioDeployment =
	| { mode: "development"; origin?: string }
	| {
			mode: "production";
			origin: string;
			hostname: string;
			owner: string;
			key: string;
	  };

const configuration = z.object({
	studio: z
		.object({ hostname: z.hostname(), owner: z.email().optional() })
		.optional(),
});

export function studioDeployment(
	plugins: readonly { id: string; cloudflare?: unknown }[] | undefined,
	env: NodeJS.ProcessEnv,
	host: string,
): StudioDeployment {
	const plugin = plugins?.find(({ id }) => id === "tunnel");
	const production = env.NODE_ENV === "production";
	const studio = configuration.parse(plugin?.cloudflare ?? {}).studio;
	if (!studio) {
		if (production)
			throw new StudioEnvironmentError(
				"Production Studio requires the cloudflare() plugin with a Studio hostname.",
			);
		return { mode: "development" };
	}
	if (host !== DEFAULT_STUDIO_HOST)
		throw new StudioEnvironmentError(
			"Cloudflare Studio requires the connector on 127.0.0.1.",
		);
	const origin = "https://" + studio.hostname;
	if (!production) return { mode: "development", origin };
	if (!studio.owner) {
		throw new StudioEnvironmentError(
			"Set the owner email for production Studio.",
		);
	}
	const key = env.SENLY_CLOUDFLARE_STUDIO_RELAY_KEY;
	if (
		!key ||
		key.length !== 43 ||
		Buffer.from(key, "base64url").toString("base64url") !== key ||
		key === env.SENLY_TUNNEL_CLOUDFLARE_RELAY_KEY
	) {
		throw new StudioEnvironmentError(
			"Set SENLY_CLOUDFLARE_STUDIO_RELAY_KEY to a separate 32-byte base64url secret for production Studio.",
		);
	}
	return {
		mode: "production",
		origin,
		hostname: studio.hostname,
		owner: studio.owner,
		key,
	};
}
