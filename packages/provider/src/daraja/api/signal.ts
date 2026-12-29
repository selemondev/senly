export async function runWithSignal<T>(
	signal: AbortSignal,
	run: () => Promise<T>,
) {
	signal.throwIfAborted();
	const cancelled = Promise.withResolvers<never>();
	const abort = () => cancelled.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	try {
		return await Promise.race([cancelled.promise, Promise.try(run)]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}
