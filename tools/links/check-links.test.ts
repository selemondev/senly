import { describe, expect, it, vi } from "vitest";

import { extractLinks, isCheckableUrl, probe } from "./check-links.ts";

describe("extractLinks", () => {
	it("finds wiki, relative and absolute links and skips code", () => {
		const markdown = [
			"See [[M-PESA payments|M-PESA-payments]] and [[Checkout]].",
			"A [guide](Customer-portal#errors) and [issue](https://github.com/a/b/issues/1).",
			"Bare https://example.org/page.",
			"`https://skipped.org/inline`",
			"```bash",
			"curl https://skipped.org/fenced",
			"```",
		].join("\n");
		const links = extractLinks("Home.md", markdown).map(
			({ kind, link }) => `${kind}:${link}`,
		);
		expect(links).toEqual([
			"wiki:M-PESA-payments",
			"wiki:Checkout",
			"relative:Customer-portal#errors",
			"url:https://github.com/a/b/issues/1",
			"url:https://example.org/page",
		]);
	});
});

describe("isCheckableUrl", () => {
	it("skips local, placeholder and template addresses", () => {
		expect(isCheckableUrl("http://localhost:3000/x")).toBe(false);
		expect(isCheckableUrl("https://shop.example.com/store/")).toBe(false);
		expect(isCheckableUrl("https://notexample.com/")).toBe(true);
		expect(isCheckableUrl("https://example.com/x")).toBe(false);
		expect(isCheckableUrl("https://host/{id}")).toBe(false);
		expect(isCheckableUrl("https://developer.safaricom.co.ke/")).toBe(true);
	});
});

it("defers a Cloudflare challenge only when the GET response still shows it", async () => {
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (request.method === "HEAD" || path === "/challenge") {
				return new Response(null, {
					status: 403,
					headers: { "cf-mitigated": "challenge" },
				});
			}
			return new Response(null, { status: path === "/denied" ? 403 : 404 });
		},
	});
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const url = new URL("/challenge", server.url).href;
		expect(await probe(url, {})).toBeNull();
		expect(warn).toHaveBeenCalledWith(
			`Deferred ${url}: Cloudflare requested a browser check (HTTP 403).`,
		);
		expect(await probe(new URL("/denied", server.url).href, {})).toBe(
			"HTTP 403",
		);
		expect(await probe(new URL("/missing", server.url).href, {})).toBe(
			"HTTP 404",
		);
	} finally {
		warn.mockRestore();
		await server.stop(true);
	}
});

it("warns when a server asks to retry after the timeout and still flags missing pages", async () => {
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			return new Response(null, {
				status: new URL(request.url).pathname === "/maintenance" ? 503 : 404,
				headers: { "Retry-After": "300" },
			});
		},
	});
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const url = new URL("/maintenance", server.url).href;
		expect(await probe(url, {})).toBeNull();
		expect(warn).toHaveBeenCalledWith(
			`Deferred ${url}: HTTP 503, retry after 300 seconds.`,
		);
		expect(await probe(new URL("/missing", server.url).href, {})).toBe(
			"HTTP 404",
		);
	} finally {
		warn.mockRestore();
		await server.stop(true);
	}
});
