import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import type { ConnectorClient, Handshake } from "./connector";
import { ConnectorError } from "./connector";

/**
 * Invalidation roots live beside the leaf keys so a mutation can drop every
 * variant of a resource at once; later phases add their resources here.
 */
export const studioQueryKeys = {
	// Keyed by pairing: a new connector run must not read a previous run's
	// cached error or identity.
	handshake: (clientId: string): string[] => ["handshake", clientId],
};

export const useHandshake = (
	client: ConnectorClient,
): UseQueryResult<Handshake, Error> =>
	useQuery({
		queryKey: studioQueryKeys.handshake(client.id),
		queryFn: ({ signal }) => client.handshake(signal),
		// The handshake is fixed for a connector run; refetching it only tells
		// us whether the connector is still alive, which the 15s poll covers.
		staleTime: Number.POSITIVE_INFINITY,
		refetchInterval: 15_000,
		// A stale token or a dead connector is a UI state, not a transient
		// error worth retrying behind the user's back.
		retry: (failureCount, error) =>
			error instanceof ConnectorError ? false : failureCount < 1,
	});
