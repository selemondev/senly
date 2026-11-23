import { SenlyError } from "@senly/errors";
import type { ProviderWatchCursorStatus } from "@senly/machines";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { integerDecimal } from "@/core/db/adapters/internal/adapter-shared";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { StreamPosition } from "@/core/payments/contract";
import type { Where } from "@/core/types/db/adapter";
import type { DbProviderWatchCursor } from "@/core/types/db/schema/db";

export interface ProviderWatchCursorKey {
	provider: string;
	network: string;
	account: string;
	stream: string;
}

export interface ProviderWatchCursorRecord extends ProviderWatchCursorKey {
	id: string;
	status: ProviderWatchCursorStatus;
	position: StreamPosition;
	created_at: Date;
	updated_at: Date;
}

export interface ProviderWatchCursorMethods {
	findProviderWatchCursor(
		key: ProviderWatchCursorKey,
	): Promise<ProviderWatchCursorRecord | null>;
	advanceProviderWatchCursor(
		key: ProviderWatchCursorKey,
		position: StreamPosition,
	): Promise<ProviderWatchCursorRecord>;
}

const cursorWhere = (key: ProviderWatchCursorKey): Where[] => [
	{ field: "provider", value: key.provider },
	{ field: "network", value: key.network },
	{ field: "account", value: key.account },
	{ field: "stream", value: key.stream },
];

const providerWatchCursorRecord = (
	row: DbProviderWatchCursor,
): ProviderWatchCursorRecord => ({
	id: row.id,
	provider: row.provider,
	network: row.network,
	account: row.account,
	stream: row.stream,
	// SAFETY: the provider_watch_cursor_status enum allows only ProviderWatchCursorStatus values.
	status: row.status as ProviderWatchCursorStatus,
	position: {
		order: integerDecimal(
			"provider_watch_cursors",
			"position_order",
			row.position_order,
		),
		token: row.position_token,
	},
	created_at: row.created_at,
	updated_at: row.updated_at,
});

const describeKey = (key: ProviderWatchCursorKey) =>
	`${key.provider}/${key.network}/${key.account}/${key.stream}`;

const backwardsRefusal = (
	key: ProviderWatchCursorKey,
	stored: StreamPosition,
	next: StreamPosition,
) =>
	new SenlyError(
		`Watch cursor ${describeKey(key)} is at order ${stored.order}, and order ${next.order} is lower. A watch cursor never moves backwards.`,
	);

export const createProviderWatchCursorMethods = (
	ctx: AdapterContext,
): ProviderWatchCursorMethods => {
	const { adapter, create, findOne, update } = ctx;

	const findRecord = async (key: ProviderWatchCursorKey) => {
		const row = await findOne("provider_watch_cursors", cursorWhere(key));
		return row ? providerWatchCursorRecord(row) : null;
	};

	const lockRecord = async (key: ProviderWatchCursorKey) => {
		const row = await update("provider_watch_cursors", cursorWhere(key), {
			updated_at: realClock.now(),
		});
		return row ? providerWatchCursorRecord(row) : null;
	};

	const insertRecord = async (
		key: ProviderWatchCursorKey,
		position: StreamPosition,
	) => {
		try {
			const row = await runWithTransaction(
				adapter,
				() =>
					create("provider_watch_cursors", {
						...key,
						position_order: position.order.toString(),
						position_token: position.token,
					}),
				{ nested: "savepoint" },
			);
			return providerWatchCursorRecord(row);
		} catch (error) {
			if (!isUniqueConstraintViolation(error)) throw error;
			return null;
		}
	};

	const settledBy = (
		key: ProviderWatchCursorKey,
		stored: ProviderWatchCursorRecord,
		next: StreamPosition,
	): ProviderWatchCursorRecord | null => {
		if (next.order < stored.position.order) {
			throw backwardsRefusal(key, stored.position, next);
		}
		if (
			next.order === stored.position.order &&
			next.token === stored.position.token
		) {
			return stored;
		}
		return null;
	};

	return {
		findProviderWatchCursor: findRecord,

		advanceProviderWatchCursor: async (key, position) => {
			const unlocked = await findRecord(key);
			if (unlocked) {
				const settled = settledBy(key, unlocked, position);
				if (settled) return settled;
			}
			return runWithTransaction(
				adapter,
				async () => {
					const stored =
						(await lockRecord(key)) ??
						(await insertRecord(key, position)) ??
						(await lockRecord(key));
					if (!stored) {
						throw new SenlyError(
							`Watch cursor ${describeKey(key)} has no row after inserting it; check that nothing deletes provider_watch_cursors rows.`,
						);
					}
					const settled = settledBy(key, stored, position);
					if (settled) return settled;
					const row = await update("provider_watch_cursors", cursorWhere(key), {
						position_order: position.order.toString(),
						position_token: position.token,
					});
					if (!row) {
						throw new SenlyError(
							`Watch cursor ${describeKey(key)} disappeared while it was locked; check that nothing deletes provider_watch_cursors rows.`,
						);
					}
					return providerWatchCursorRecord(row);
				},
				{ requireTransaction: true },
			);
		},
	};
};
