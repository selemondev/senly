import { SmsBodyTooLargeError } from "./contract.js";

const maxBytes = 64 * 1024;
const timeoutMs = 5000;
export async function readCallbackBody(request: Request) {
	const { body, signal } = request;
	if (!body || body.locked || signal.aborted) return null;
	const reader = body.getReader();
	const bytes = new Uint8Array(maxBytes);
	let offset = 0;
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
			if (value.byteLength > maxBytes - offset) {
				cancel();
				throw new SmsBodyTooLargeError();
			}
			bytes.set(value, offset);
			offset += value.byteLength;
		}
		return new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(bytes.subarray(0, offset));
	} catch (error) {
		if (error instanceof SmsBodyTooLargeError) throw error;
		return null;
	} finally {
		signal.removeEventListener("abort", cancel);
		clearTimeout(timer);
		reader.releaseLock();
	}
}
