import { expect, test } from "vitest";

import { previewSmsRoute, type SmsAdapter } from "../src/index.js";
import { twilio } from "../src/twilio/index.js";

function provider(id: string, countries?: SmsAdapter["countries"]): SmsAdapter {
	return {
		id,
		...(countries && { countries }),
		connect() {
			throw new Error("Preview must not connect");
		},
	};
}

test("preview distinguishes shared country prefixes and preserves declared order", () => {
	const providers = [
		provider("canada", ["CA"]),
		provider("north", ["CA", "US"]),
		provider("global"),
		provider("east", ["KE"]),
	];
	expect(previewSmsRoute(providers, { to: "+14165550123" })).toEqual({
		country: "CA",
		provider: "canada",
		fallbacks: ["north", "global"],
	});
	expect(previewSmsRoute(providers, { to: "+14155550123" })).toEqual({
		country: "US",
		provider: "north",
		fallbacks: ["global"],
	});
	expect(previewSmsRoute(providers, { to: "+254712345678" })).toEqual({
		country: "KE",
		provider: "global",
		fallbacks: ["east"],
	});
});

test("preview accepts a single Twilio account without reading provider credentials", () => {
	const account = twilio({
		from: "+14155550123",
		key: "west",
		countries: ["US"],
	});
	expect(previewSmsRoute(account, { to: "+14155550124" })).toEqual({
		country: "US",
		provider: "twilio:west",
		fallbacks: [],
	});
	expect(() =>
		previewSmsRoute([account, account], { to: "+14155550124" }),
	).toThrow('Duplicate SMS provider "twilio:west"');
});

test("route errors distinguish unsupported countries from malformed numbers without exposing recipients", () => {
	const local = provider("local", ["KE"]);
	const to = "+14165550123";
	expect(() => previewSmsRoute(local, { to })).toThrow(
		expect.objectContaining({
			code: "SMS_NO_ROUTE",
			message: expect.stringContaining("CA"),
		}),
	);
	expect(() => previewSmsRoute(local, { to })).not.toThrow(to);
	expect(() => previewSmsRoute(local, { to: "+2541" })).toThrow(
		expect.objectContaining({ code: "SMS_INVALID_DESTINATION" }),
	);
	expect(() => previewSmsRoute([], { to })).toThrow(
		"at least one SMS provider",
	);
});
