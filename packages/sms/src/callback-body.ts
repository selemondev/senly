import { SmsBodyTooLargeError } from "./contract.js";

const maxBytes = 64 * 1024;
const timeoutMs = 5000;

export async function readCallbackBody(
	request: Request,
	deadline?: AbortSignal,
) {
	const { body } = request;
	const signal = deadline
		? AbortSignal.any([request.signal, deadline])
		: request.signal;
	if (!body || body.locked || signal.aborted) return null;
	const reader = body.getReader();
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	let text = "";
	let size = 0;
	let canceled = false;
	const cancel = () => {
		if (canceled) return;
		canceled = true;
		void reader.cancel().catch(() => {});
	};
	const end = Date.now() + timeoutMs;
	const timer = setTimeout(cancel, timeoutMs);
	signal.addEventListener("abort", cancel, { once: true });
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (canceled || Date.now() >= end) {
				cancel();
				return null;
			}
			if (done) break;
			if (!(value instanceof Uint8Array)) {
				cancel();
				return null;
			}
			if (value.byteLength > maxBytes - size) throw new SmsBodyTooLargeError();
			size += value.byteLength;
			text += decoder.decode(value, { stream: true });
		}
		return text + decoder.decode();
	} catch (error) {
		cancel();
		if (error instanceof SmsBodyTooLargeError) throw error;
		return null;
	} finally {
		signal.removeEventListener("abort", cancel);
		clearTimeout(timer);
		reader.releaseLock();
	}
}
