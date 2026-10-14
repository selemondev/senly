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
import { createStudioGuard, studioOriginAllowlist } from "./security";
import { renderShellPage } from "./shell";
import { createShellAssets } from "./shell-bundle";
import { createReferenceAssets } from "./static";
import type { ReferenceAssets } from "./static";

export { buildHandshake } from "./handshake";
export type { HandshakeInfo } from "./handshake";

export const startStudioConnector = async (options: {
	port: number;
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
	const allowedOrigins = studioOriginAllowlist(options.port);
	const ctx: StudioRouterContext = {
		guard: createStudioGuard(options.token, allowedOrigins),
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
		void handleStudioRequest(request, response, ctx);
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, "127.0.0.1", () => resolve());
	});

	const address = server.address();
	const boundPort =
		address !== null && typeof address === "object"
			? address.port
			: options.port;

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
		url: `http://127.0.0.1:${boundPort}`,
		stop: async () => {
			await closeServer();
			await options.database?.close();
			await options.journal?.flush();
		},
	};
};
