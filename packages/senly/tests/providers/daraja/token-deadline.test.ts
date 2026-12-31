import { afterEach, expect, test, vi } from "vitest";

import { accepted, connected, timed, push } from "./client-fixture";
import { token } from "./token-provider-fixture";
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});
test.each([24000, 28001])(
	"a rejection at %i ms never lets a refresh extend the original deadline",
	async (delay) => {
		timed();
		let posts = 0,
			grants = 0;
		const { send, unsent } = connected(async (_, init) => {
			if (init.method === "GET") {
				if (++grants > 1)
					await new Promise((resolve) => setTimeout(resolve, 4500));
				return token();
			}
			posts++;
			await new Promise((resolve) => setTimeout(resolve, delay));
			return Response.json({ errorCode: "404.001.03" }, { status: 401 });
		});
		const pending = Promise.allSettled([send()]);
		await vi.advanceTimersByTimeAsync(28000);
		const [result] = await pending;
		expect(result.status).toBe("rejected");
		expect(unsent.size).toBe(0);
		await vi.advanceTimersByTimeAsync(5000);
		expect(posts).toBe(1);
		expect(grants).toBe(delay < 28000 ? 2 : 1);
	},
);
test("cancelling one waiter does not abort the other or send the cancelled payment", async () => {
	const grant = Promise.withResolvers<Response>();
	let calls = 0;
	const { send, client } = connected((_, init) => {
		calls++;
		return init.method === "GET" ? grant.promise : accepted();
	});
	const controller = new AbortController();
	const first = client.stkPush(push, { signal: controller.signal });
	const second = send();
	controller.abort();
	await expect(first).rejects.toThrow();
	grant.resolve(token());
	await expect(second).resolves.toMatchObject({ ResponseCode: "0" });
	expect(calls).toBe(2);
});
