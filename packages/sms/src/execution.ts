import { channel } from "node:diagnostics_channel";

import { defineProviderLog } from "@senly/provider";

import { SmsBusyError } from "./contract.js";

const diagnostics = channel("senly.sms.provider");
export function report(
	action: string,
	provider: string,
	code: string,
	message: string,
) {
	if (diagnostics.hasSubscribers)
		diagnostics.publish({ action, provider: { provider }, error: { code } });
	defineProviderLog({ action, provider: { provider } }).warn(message, {
		outcome: "failed",
		error: { code },
		details: { reason: code },
	});
}

export function waitFor<T>(
	promise: Promise<T>,
	signal?: AbortSignal,
): Promise<T> {
	if (!signal) return promise;
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason);
		if (!signal.aborted)
			signal.addEventListener("abort", abort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", abort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener("abort", abort);
				reject(error);
			},
		);
		if (signal.aborted) abort();
	});
}

export function deadline(timeoutMs: number, parent?: AbortSignal) {
	const controller = new AbortController();
	const expires = Date.now() + timeoutMs;
	const timer = setTimeout(
		() =>
			controller.abort(
				new DOMException("SMS operation timed out", "TimeoutError"),
			),
		timeoutMs,
	);
	const abort = () => controller.abort(parent?.reason);
	if (parent?.aborted) abort();
	else parent?.addEventListener("abort", abort, { once: true });
	return {
		signal: controller.signal,
		expires,
		abort,
		clear() {
			clearTimeout(timer);
			parent?.removeEventListener("abort", abort);
		},
	};
}

export function pool(limit: number, queueLimit: number) {
	let running = 0;
	const waiting = new Set<() => void>();
	async function acquire(signal: AbortSignal) {
		signal.throwIfAborted();
		if (running < limit) {
			running++;
			return;
		}
		if (waiting.size >= queueLimit) throw new SmsBusyError();
		await new Promise<void>((resolve, reject) => {
			const enter = () => {
				signal.removeEventListener("abort", leave);
				resolve();
			};
			const leave = () => {
				waiting.delete(enter);
				reject(signal.reason);
			};
			waiting.add(enter);
			signal.addEventListener("abort", leave, { once: true });
		});
	}
	function release() {
		const next = waiting.values().next().value;
		if (next) {
			waiting.delete(next);
			next();
		} else running--;
	}
	return async function run<T>(signal: AbortSignal, task: () => Promise<T>) {
		await acquire(signal);
		try {
			signal.throwIfAborted();
			return await task();
		} finally {
			release();
		}
	};
}
