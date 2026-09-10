import { createContext, useContext } from "react";

import type { ConnectorClient, Handshake } from "../lib/connector";

export type StudioConnection = {
	client: ConnectorClient;
	handshake: Handshake;
};

/**
 * Only mounted once the handshake succeeded, so every page below can read the
 * connector's identity without re-handling the not-connected states.
 */
export const ConnectionContext = createContext<StudioConnection | null>(null);

export const useConnection = (): StudioConnection => {
	const value = useContext(ConnectionContext);
	if (value === null) {
		throw new Error("studio: useConnection requires a connected shell");
	}
	return value;
};
