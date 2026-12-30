import { createServer } from "node:http";

import type { DatabaseLane } from "../lanes/database";
import type { DomainRoute } from "../lanes/domain";
import type { JobsRouteHandlers } from "../lanes/jobs";
import type { ReferenceLane } from "../lanes/reference";
import type { SystemRoute } from "../lanes/system";
import type { HandshakeInfo } from "./handshake";
import type { RpcJournal } from "./journal";
import { handleStudioRequest } from "./router";
import type { StudioRouterContext } from "./router";
import {
	DEFAULT_STUDIO_HOST,
	createStudioGuard,
	isWildcardHost,
	studioOriginAllowlist,
	studioUrl,
} from "./security";
import { renderShellPage } from "./shell";
import { createShellAssets } from "./shell-bundle";
import { createReferenceAssets } from "./static";
import type { ReferenceAssets } from "./static";

export { buildHandshake } from "./handshake";
export type { HandshakeInfo } from "./handshake";

export const startStudioConnector = async (options: {
	port: number;
	host?: string | undefined;
	hostedOrigin?: string;
	token: string;
	handshake: HandshakeInfo;
	database?: DatabaseLane | undefined;
	reference?: ReferenceLane | undefined;
	referenceAssets?: ReferenceAssets | undefined;
	shellRoot?: string | undefined;
	domain?: DomainRoute[] | undefined;
	system?: { routes: SystemRoute[] } | undefined;
	jobs?: JobsRouteHandlers | undefined;
	journal?: RpcJournal | undefined;
}): Promise<{ url: string; stop(): Promise<void> }> => {
	const host = options.host ?? DEFAULT_STUDIO_HOST;
	const production = options.handshake.environment === "production";
	if (production && (host !== DEFAULT_STUDIO_HOST || options.port !== 0))
		throw new Error(
			"Production Studio requires a private ephemeral loopback port.",
		);
	const allowedOrigins = production
		? []
		: studioOriginAllowlist(options.port, host, options.hostedOrigin);
	const ctx: StudioRouterContext = {
		guard: createStudioGuard(options.token, allowedOrigins, {
			acceptRequestHost: isWildcardHost(host),
		}),
		allowedOrigins,
		handshake: options.handshake,
		database: options.database ?? null,
		domain: options.domain ?? null,
		system: options.system?.routes ?? null,
		jobs: options.jobs ?? null,
		journal: options.journal ?? null,
		reference: options.reference ?? null,
		referenceAssets: options.referenceAssets ?? createReferenceAssets(),
		shellAssets: createShellAssets({
			root: options.shellRoot,
			shellHtml: renderShellPage(options.handshake),
		}),
	};

	const server = createServer((request, response) => {
		if (production && !request.url?.startsWith("/api/studio/")) {
			response.writeHead(404).end();
			return;
		}
		void handleStudioRequest(request, response, ctx);
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, host, () => resolve());
	});

	const address = server.address();
	const boundPort = address instanceof Object ? address.port : options.port;

	const closeServer = (): Promise<void> =>
		new Promise<void>((resolve, reject) => {
			server.closeAllConnections();
			if (!server.listening) {
				resolve();
				return;
			}
			server.close((error) =>
				error === undefined ? resolve() : reject(error),
			);
		});

	return {
		url: studioUrl(host, boundPort),
		stop: async () => {
			await closeServer();
			await options.database?.close();
			await options.journal?.flush();
		},
	};
};
