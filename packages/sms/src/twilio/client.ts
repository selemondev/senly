import { AsyncLocalStorage } from "node:async_hooks";

import Twilio from "twilio";

import { retryAfterMs } from "../retry-after.js";

export type RequestScope = {
	signal: AbortSignal;
	retryAfterMs?: number;
};

const scope = new AsyncLocalStorage<RequestScope>();

export function connect(accountSid: string, authToken: string) {
	const httpClient = new Twilio.RequestClient({
		timeout: 10000,
		autoRetry: false,
	});
	httpClient.axios.interceptors.request.use((request) => {
		const active = scope.getStore();
		if (!active)
			throw new Error("A Twilio SMS request needs a cancellation signal.");
		request.signal = active.signal;
		return request;
	});
	httpClient.axios.interceptors.response.use((response) => {
		const active = scope.getStore();
		if (active && response.status === 429)
			active.retryAfterMs = retryAfterMs(response.headers["retry-after"]);
		return response;
	});
	const client = Twilio(accountSid, authToken, {
		httpClient,
		logLevel: "error",
	});
	return async <T>(
		context: RequestScope,
		run: (client: Twilio.Twilio) => Promise<T>,
	) => {
		try {
			return await scope.run(context, run, client);
		} finally {
			httpClient.lastRequest = undefined;
			httpClient.lastResponse = undefined;
		}
	};
}
