import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import type {
	RelatedKey,
	RelatedPage,
} from "../../../src/lanes/domain/related/contract";
import type { DomainClient } from "./domain-client";
import { retryTransportOnly } from "./queries";
import type { RelatedWireQuery } from "./related-table-state";

export const relatedQueryKey = (
	clientId: string,
	key: RelatedKey,
	parentId: string,
	query: RelatedWireQuery,
): unknown[] => ["domain", clientId, "related", key, parentId, query];

export const useRelatedList = <K extends RelatedKey>(
	client: DomainClient,
	key: K,
	parentId: string,
	query: RelatedWireQuery,
): UseQueryResult<RelatedPage<K>, Error> =>
	useQuery({
		queryKey: relatedQueryKey(client.id, key, parentId, query),
		queryFn: ({ signal }) => client.fetchRelated(key, parentId, query, signal),
		placeholderData: (previous, previousQuery) =>
			previousQuery?.queryKey[3] === key &&
			previousQuery.queryKey[4] === parentId
				? previous
				: undefined,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});
