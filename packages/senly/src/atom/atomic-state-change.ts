import { runWithTransaction } from "@/core/context";
import type { CreateEventInput } from "@/core/db/adapters/internal-adapter";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

type AtomicChangeInput<TResult, TPostCommit> = {
	execute: () => Promise<TResult>;
	event: (result: TResult) => CreateEventInput | null;
	afterEvent?: (args: {
		result: TResult;
		event: Awaited<ReturnType<InternalAdapter["createEvent"]>>;
	}) => Promise<TPostCommit>;
};

/**
 * Applies a state change and its domain event inside a single DB transaction.
 * The persistence write, the event row, and `afterEvent` all run INSIDE the
 * transaction and commit or roll back together — `afterEvent` is for writes
 * that must be atomic with the change (audit logs, idempotency completion),
 * not for network side effects. Use `runPostCommitEffects` for those.
 */
export const atomicStateChange = async <TResult, TAfterEvent = void>(
	adapter: DBAdapter<SenlyOptions>,
	internalAdapter: InternalAdapter,
	change: AtomicChangeInput<TResult, TAfterEvent>,
) => {
	return runWithTransaction(adapter, async () => {
		const result = await change.execute();

		const eventInput = change.event(result);
		if (!eventInput) return { result, event: null };

		const event = await internalAdapter.createEvent({
			...eventInput,
			idempotency_key:
				eventInput.idempotency_key ?? `ik_${crypto.randomUUID()}`,
		});

		const afterEvent = change.afterEvent
			? await change.afterEvent({ result, event })
			: undefined;

		return { result, event, afterEvent };
	});
};
