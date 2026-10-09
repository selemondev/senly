import { createServer } from "node:http";

import type { DatabaseLane } from "../lanes/database";
import type { DomainRoute } from "../lanes/domain";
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
	/** Absent when the connector runs without a readable database. */
	database?: DatabaseLane | undefined;
	/** Absent when the instance's context could not be reached. */
	reference?: ReferenceLane | undefined;
	/** Defaults to the bundle shipped beside this package, which explains how to build it when missing. */
	referenceAssets?: ReferenceAssets | undefined;
	/** A path rather than a mount, because the fallback page is always this connector's banner shell. */
	shellRoot?: string | undefined;
	/** Absent when the instance's context could not be reached. */
	domain?: DomainRoute[] | undefined;
	/** Absent when no system lane was built; system paths answer 501. */
	system?: { routes: SystemRoute[] } | undefined;
	/** Absent only in suites that boot a bare connector; `launchStudio` always supplies one. */
	journal?: RpcJournal | undefined;
}): Promise<{ url: string; stop(): Promise<void> }> => {
	const allowedOrigins = studioOriginAllowlist(options.port);
	// Built once at boot because the guard, banner page and asset mounts never change for this connector.
	const ctx: StudioRouterContext = {
		guard: createStudioGuard(options.token, allowedOrigins),
		allowedOrigins,
		handshake: options.handshake,
		database: options.database ?? null,
		domain: options.domain ?? null,
		system: options.system?.routes ?? null,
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

	// Report the bound port, because tests pass 0 to get any free port.
	const address = server.address();
	const boundPort =
		address !== null && typeof address === "object"
			? address.port
			: options.port;

	const closeServer = (): Promise<void> =>
		new Promise<void>((resolve, reject) => {
			// Drops keep-alive sockets so close() does not wait on an idle browser tab (Node 18.2+ and Bun).
			server.closeAllConnections();
			// Node keeps listening until close(); Bun also tears down the listener here, and a follow-up
			// close() would reject with ERR_SERVER_NOT_RUNNING.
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
			// The lane owns the driver handle it opened for this run.
			await options.database?.close();
			// Let the last entries land before the process can exit.
			await options.journal?.flush();
		},
	};
};
