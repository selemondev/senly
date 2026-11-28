import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { eventSequenceScope, nextSequenceValue } from "@/core/db/sequences";
import { stripPrefix } from "@/core/db/utils";

export const allocateEventSequence = async (
	ctx: Pick<AdapterContext, "create" | "increment">,
	objectType: string | null | undefined,
	objectId: string | null | undefined,
): Promise<number | null> => {
	if (!objectType || !objectId) return null;
	return nextSequenceValue(
		ctx,
		eventSequenceScope(objectType),
		stripPrefix(objectId),
	);
};
