const SSE_RESPONSE_HEADERS = {
	"Content-Type": "text/event-stream",
	"Cache-Control": "no-cache, no-transform",
	Connection: "keep-alive",
	"X-Accel-Buffering": "no",
} as const;

export interface SseConnection {
	send(frame: string): void;
}

/**
 * Build a Server-Sent Events response with keepalive heartbeats and unified
 * cleanup. Cleanup runs once on request abort, stream cancellation, or
 * enqueue failure; `subscribe` returns the unsubscribe callback to run then.
 */
export const createSseResponse = (
	subscribe: (connection: SseConnection) => (() => void) | undefined,
	options?: { signal?: AbortSignal; heartbeatMs?: number },
): Response => {
	const encoder = new TextEncoder();
	const heartbeatMs = options?.heartbeatMs ?? 15_000;
	let cleanup = () => {};

	const stream = new ReadableStream<Uint8Array>({
		start: (controller) => {
			let closed = false;
			let unsubscribe: (() => void) | undefined;
			let heartbeat: ReturnType<typeof setInterval> | undefined;

			cleanup = () => {
				if (closed) return;
				closed = true;
				if (heartbeat) clearInterval(heartbeat);
				unsubscribe?.();
				try {
					controller.close();
				} catch {}
			};

			const send = (frame: string) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(frame));
				} catch {
					cleanup();
				}
			};

			heartbeat = setInterval(() => {
				send(`: keepalive ${Date.now()}\n\n`);
			}, heartbeatMs);

			unsubscribe = subscribe({ send });
			options?.signal?.addEventListener("abort", cleanup, { once: true });
		},
		cancel: () => {
			cleanup();
		},
	});

	return new Response(stream, { headers: SSE_RESPONSE_HEADERS });
};
