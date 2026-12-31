import { expect, test } from "vitest";

import { connected, accepted } from "./client-fixture";
import { token } from "./token-provider-fixture";
test("independent connections authenticate locally and never borrow one another's bearer token", async () => {
	function connection(value: string) {
		let grants = 0;
		const seen: string[] = [];
		const { send } = connected((_, init) => {
			if (init.method === "GET") {
				grants++;
				return token(value);
			}
			seen.push(new Headers(init.headers).get("authorization")!);
			return accepted();
		});
		return { send, seen, grants: () => grants };
	}
	const a = connection("first"),
		b = connection("second");
	await Promise.all([a.send(), b.send(), b.send(), a.send()]);
	expect([a.grants(), b.grants()]).toEqual([1, 1]);
	expect(a.seen).toEqual(["Bearer first", "Bearer first"]);
	expect(b.seen).toEqual(["Bearer second", "Bearer second"]);
});
