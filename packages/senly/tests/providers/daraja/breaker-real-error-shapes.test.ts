import { afterEach, expect, test, vi } from "vitest";

import { accepted, timed } from "./client-fixture";
import { connectDaraja, token } from "./token-provider-fixture";
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});
test("empty 503 responses during authentication pause both operations before a single recovery probe", async () => {
	timed();
	let grants = 0,
		posts = 0;
	const { prompt, reverse } = await connectDaraja((_, init) => {
		if (init.method === "GET")
			return ++grants <= 4 ? new Response(null, { status: 503 }) : token();
		posts++;
		return accepted();
	});
	const waiting = Promise.all([prompt("one"), reverse()]);
	await vi.advanceTimersByTimeAsync(7000);
	expect(await waiting).toEqual(
		Array(2).fill({ kind: "not_sent", reason: "request_not_sent" }),
	);
	await vi.advanceTimersByTimeAsync(29999);
	expect(await prompt("two")).toMatchObject({ kind: "not_sent" });
	expect({ grants, posts }).toEqual({ grants: 4, posts: 0 });
	await vi.advanceTimersByTimeAsync(1);
	expect(await Promise.all([prompt("three"), prompt("four")])).toMatchObject([
		{ kind: "started" },
		{ kind: "started" },
	]);
	expect({ grants, posts }).toEqual({ grants: 5, posts: 2 });
});
test("an empty 503 after dispatch is ambiguous and never replayed", async () => {
	let posts = 0;
	const { prompt, reverse } = await connectDaraja((_, init) => {
		if (init.method === "GET") return token();
		posts++;
		return new Response(null, { status: 503 });
	});
	expect(await Promise.all([prompt("one"), reverse()])).toEqual([
		{ kind: "outcome_unknown" },
		{ kind: "outcome_unknown" },
	]);
	expect(posts).toBe(2);
});
