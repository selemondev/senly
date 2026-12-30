export function observeStream<T>(
	source: ReadableStream<T>,
	read: (value: T) => void | Promise<void>,
	finish: (cause?: unknown) => void,
) {
	const reader = source.getReader();
	let reading = false;
	let closed = false;
	let done = false;
	const end = (cause?: unknown) => {
		if (done) return;
		done = true;
		reader.releaseLock();
		finish(cause);
	};
	return new ReadableStream<T>({
		start(controller) {
			void reader.closed.then(
				() => {
					closed = true;
					if (!reading && !done) {
						controller.close();
						end();
					}
				},
				(cause) => {
					if (!done) controller.error(cause);
					end(cause);
				},
			);
		},
		async pull(controller) {
			if (done) return;
			reading = true;
			try {
				const next = await reader.read();
				if (done) return;
				if (!next.done) {
					const pending = read(next.value);
					if (pending) await pending;
					if (done) return;
					controller.enqueue(next.value);
				}
				if (next.done || closed) {
					controller.close();
					end();
				}
			} catch (cause) {
				if (done) return;
				controller.error(cause);
				end(cause);
			} finally {
				reading = false;
			}
		},
		cancel(reason) {
			const pending = reader.cancel(reason);
			end(new Error("Stream cancelled"));
			return pending;
		},
	});
}
