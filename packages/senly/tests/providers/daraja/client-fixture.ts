import {
	createDarajaClient,
	createDarajaTransport,
} from "@senly/provider/daraja/client";
import { vi } from "vitest";

import {
	darajaClientOptions,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";

export const callOptions = { signal: new AbortController().signal };
export const push = {
	phone_number: "254712345678",
	amount: 10_000,
	account_reference: "pi_1",
};
export const accepted = () =>
	Response.json({
		MerchantRequestID: "mr_1",
		CheckoutRequestID: "ws_CO_1",
		ResponseCode: "0",
	});

export function connected(
	reply: (url: string, init: RequestInit) => Promise<Response> | Response,
) {
	const unsent = new Set<unknown>();
	const markRequestNotSent = (cause: unknown) => unsent.add(cause);
	const fetcher = Object.assign(
		async (url: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) =>
			reply(String(url), init ?? {}),
		{ preconnect: globalThis.fetch.preconnect },
	);
	const request = createDarajaTransport(
		TEST_DARAJA_SETTINGS,
		markRequestNotSent,
		fetcher,
	);
	const client = createDarajaClient({
		...darajaClientOptions(request),
		markRequestNotSent,
	});
	return { unsent, client, send: () => client.stkPush(push, callOptions) };
}

export function timed() {
	vi.useFakeTimers();
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
		const controller = new AbortController();
		setTimeout(
			() => controller.abort(new DOMException("timed out", "TimeoutError")),
			ms,
		);
		return controller.signal;
	});
}
