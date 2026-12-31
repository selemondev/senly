import { expect, test } from "vitest";

import { connected, accepted } from "./client-fixture";
import { token } from "./token-provider-fixture";
const refused = () =>
	Response.json(
		{ errorCode: "404.001.03", errorMessage: "Invalid Access Token" },
		{ status: 401 },
	);
test.each([false, true])(
	"a burst shares one refresh even when one rejection arrives late (%s)",
	async (late) => {
		const posts: string[] = [];
		let requests = 0;
		const release = Promise.withResolvers<void>();
		const { send } = connected(async (_, init) => {
			if (init.method === "GET") return token("token" + ++requests);
			const auth = new Headers(init.headers).get("authorization")!;
			posts.push(auth);
			if (auth === "Bearer token1") {
				if (late && posts.length === 1) await release.promise;
				return refused();
			}
			release.resolve();
			return accepted();
		});
		await Promise.all([send(), send()]);
		await send();
		expect(requests).toBe(2);
		expect(posts).toEqual([
			"Bearer token1",
			"Bearer token1",
			"Bearer token2",
			"Bearer token2",
			"Bearer token2",
		]);
	},
);
test("a second token rejection ends the request", async () => {
	let requests = 0,
		posts = 0;
	const { send } = connected((_, init) => {
		if (init.method === "GET") return token("token" + ++requests);
		posts++;
		return refused();
	});
	await expect(send()).rejects.toThrow();
	expect({ requests, posts }).toEqual({ requests: 2, posts: 2 });
});
test("one rejected grant fails every waiter before dispatch", async () => {
	let calls = 0;
	const { send, unsent } = connected(() => {
		calls++;
		return refused();
	});
	const results = await Promise.allSettled([send(), send()]);
	expect(calls).toBe(1);
	for (const result of results)
		expect(result.status === "rejected" && unsent.has(result.reason)).toBe(
			true,
		);
});
