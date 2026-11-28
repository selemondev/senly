export function untilAborted<T>(
	pending: Promise<T>,
	signal: AbortSignal,
): Promise<T> {
	if (signal.aborted) {
		pending.catch(() => undefined);
		return Promise.reject(signal.reason);
	}
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		pending.then(resolve, reject).finally(() => {
			signal.removeEventListener("abort", onAbort);
		});
	});
}
