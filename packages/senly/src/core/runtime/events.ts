/**
 * Refactor notes:
 * - Collapsed simple wrapper functions to shorter equivalents.
 * - Kept runtime event emission and SSE serialization behavior unchanged.
 */
export interface SenlyRuntimeEvent<T = unknown> {
	id: string;
	type: string;
	data: T;
	timestamp: number;
}

type RuntimeEventListener = (event: SenlyRuntimeEvent) => void;

export interface SenlyRuntimeEvents {
	emit<T = unknown>(event: {
		type: string;
		data: T;
		id?: string;
		timestamp?: number;
	}): SenlyRuntimeEvent<T>;
	subscribe(listener: RuntimeEventListener): () => void;
}

export const createRuntimeEvents = (): SenlyRuntimeEvents => {
	const listeners = new Set<RuntimeEventListener>();

	return {
		emit<T = unknown>(event: {
			type: string;
			data: T;
			id?: string;
			timestamp?: number;
		}) {
			const normalized = {
				id: event.id ?? crypto.randomUUID(),
				type: event.type,
				data: event.data,
				timestamp: event.timestamp ?? Date.now(),
			};

			for (const listener of listeners) {
				try {
					listener(normalized);
				} catch {}
			}

			return normalized;
		},
		subscribe(listener: RuntimeEventListener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
};

export const serializeSseEvent = (event: SenlyRuntimeEvent): string =>
	[
		`id: ${event.id}`,
		`event: ${event.type}`,
		`data: ${JSON.stringify({
			...event,
			data: event.data,
		})}`,
		"",
		"",
	].join("\n");
