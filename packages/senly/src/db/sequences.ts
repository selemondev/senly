import { SenlyError } from "@senly/errors";

import { runInSavepoint } from "@/core/context/transaction";
import type { AdapterOperations } from "@/core/db/hooks";
import { isUniqueConstraintViolation } from "@/core/idempotency";

type SequenceOperations = Pick<AdapterOperations, "create" | "increment">;

export const INVOICE_NUMBER_SCOPE = "invoice_number";

export const eventSequenceScope = (objectType: string): string =>
	`event:${objectType}`;

export const ensureSequence = async (
	operations: Pick<AdapterOperations, "create">,
	scope: string,
	key: string,
): Promise<void> => {
	try {
		await runInSavepoint(() =>
			operations.create("sequences", { scope, key, last_value: 0 }),
		);
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
	}
};

export const nextSequenceValue = async (
	operations: SequenceOperations,
	scope: string,
	key: string,
): Promise<number> => {
	const where = [
		{ field: "scope", value: scope },
		{ field: "key", value: key },
	];
	const next = await operations.increment("sequences", where, "last_value", 1);
	if (next !== null) return next;
	try {
		await runInSavepoint(() =>
			operations.create("sequences", { scope, key, last_value: 1 }),
		);
		return 1;
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
	}
	const raced = await operations.increment("sequences", where, "last_value", 1);
	if (raced === null) {
		throw new SenlyError(
			`sequences has no row for ${scope}:${key} after another writer created it; check that nothing deletes sequence rows.`,
		);
	}
	return raced;
};
