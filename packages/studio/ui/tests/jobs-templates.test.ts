import { readFileSync } from "node:fs";

import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import type { DiscordJobPayload } from "@/core/plugins/discord/types";
import type { GithubJobPayload } from "@/core/plugins/github/types";
import type { SlackJobPayload } from "@/core/plugins/slack/types";
import type {
	EmailJobData,
	InvoiceJobData,
	PaymentJobData,
	SubscriptionJobData,
	TestClockJobData,
	WebhookJobData,
} from "@/core/types/queues.interface";

import {
	EMAIL_TEMPLATES,
	JOB_TEMPLATES,
	templateForJob,
	templatesForQueue,
} from "../src/routes/jobs/templates";
import type {
	BETTER_AUTH_TEMPLATES,
	DISCORD_TEMPLATES,
	GITHUB_TEMPLATES,
	INVOICE_TEMPLATES,
	PAYMENT_TEMPLATES,
	SLACK_TEMPLATES,
	SUBSCRIPTION_TEMPLATES,
	TEST_CLOCK_TEMPLATES,
	WEBHOOK_TEMPLATES,
} from "../src/routes/jobs/templates";

const senlySource = (path: string): string =>
	readFileSync(new URL(`../../../senly/src/${path}`, import.meta.url), "utf8");

const queuesInterface = senlySource("types/queues.interface.ts");

const documentedUnion = (alias: string): Map<string, boolean> => {
	const start = queuesInterface.indexOf(`type ${alias} =`);
	expect(start, `${alias} is declared`).toBeGreaterThan(-1);
	const block = queuesInterface.slice(
		start,
		queuesInterface.indexOf("\n\n", start),
	);
	return new Map(
		block
			.split(/[|=]\s*\{/)
			.slice(1)
			.map((member): [string, boolean] => {
				const type = /type: "([^"]+)"/.exec(member)?.[1];
				expect(type, `a ${alias} member has a type`).toBeDefined();
				return [type ?? "", /\bdata:/.test(member)];
			}),
	);
};

const DISPATCHING_QUEUES = {
	webhook: "WebhookJobData",
	payment: "PaymentJobData",
	invoice: "InvoiceJobData",
	subscription: "SubscriptionJobData",
	email: "EmailJobData",
	testClock: "TestClockJobData",
} as const;

const PLUGIN_SOURCES = {
	"plugin:discord": "plugins/discord/index.ts",
	"plugin:github": "plugins/github/index.ts",
	"plugin:slack": "plugins/slack/index.ts",
	"plugin:betterAuth": "plugins/better-auth/index.ts",
} as const;

type BetterAuthJobPayload =
	| {
			readonly auth_subject_id: string;
			readonly email: string;
			readonly email_verified?: boolean;
			readonly name: string | null;
	  }
	| { readonly auth_subject_id: string }
	| { readonly customer_id: string };

// STRUCTURAL: checks whether an arbitrary job template value is a plain Object instance
const isPlainObject = (value: unknown): boolean =>
	value !== null &&
	value !== undefined &&
	!Array.isArray(value) &&
	Object.getPrototypeOf(value) === Object.prototype;

describe("job templates", () => {
	it("covers every core queue and every bundled plugin queue", () => {
		expect(Object.keys(JOB_TEMPLATES).sort()).toEqual(
			[
				...Object.keys(DISPATCHING_QUEUES),
				...Object.keys(PLUGIN_SOURCES),
			].sort(),
		);
	});

	it("gives every template a JSON object payload that survives a round trip", () => {
		for (const [queue, templates] of Object.entries(JOB_TEMPLATES)) {
			expect(templates.length, queue).toBeGreaterThan(0);
			for (const template of templates) {
				expect(isPlainObject(template.data), template.id).toBe(true);
				expect(JSON.parse(JSON.stringify(template.data))).toEqual(
					template.data,
				);
				expect(template.name.trim(), template.id).not.toBe("");
			}
			const ids = templates.map((template) => template.id);
			expect(new Set(ids).size, `${queue} ids are unique`).toBe(ids.length);
		}
	});

	const LEGACY_PROVIDER_PAYMENT_JOBS = new Set([
		"callback",
		"refund_result",
		"payout_result",
		"c2b_confirmation_verification",
		"c2b_transaction_status_verification",
		"c2b_held_confirmation",
		"stk_receipt_verification",
		"stk_prompt_charge_check",
	]);

	it.each(Object.entries(DISPATCHING_QUEUES))(
		"matches %s payload types to %s",
		(queue, alias) => {
			const union = documentedUnion(alias);
			const templates = templatesForQueue(queue);
			for (const template of templates) {
				const parsedType = z.string().safeParse(template.data.type);
				expect(parsedType.success, template.id).toBe(true);
				const type = parsedType.success ? parsedType.data : "";
				expect(template.id).toBe(type);
				expect(union.has(type), `${type} is in ${alias}`).toBe(true);
				expect(isPlainObject(template.data.data), `${template.id} data`).toBe(
					union.get(type),
				);
			}
			const expected =
				queue === "payment"
					? [...union.keys()].filter(
							(key) => !LEGACY_PROVIDER_PAYMENT_JOBS.has(key),
						)
					: [...union.keys()];
			expect(templates.map((template) => template.id).sort()).toEqual(
				expected.sort(),
			);
		},
	);

	it("names email jobs the way the email queue does", () => {
		for (const template of EMAIL_TEMPLATES) {
			expect(template.name).toBe(`email:${template.data.type}`);
		}
	});

	it.each(Object.entries(PLUGIN_SOURCES))(
		"names %s jobs after the plugin's job definitions",
		(queue, path) => {
			const defined = [
				...senlySource(path).matchAll(/^\t+(\w+): defineSenlyJob\b/gm),
			].map((match) => match[1]);
			const templates = templatesForQueue(queue);
			expect(templates.map((template) => template.name).sort()).toEqual(
				defined.sort(),
			);
			for (const template of templates) {
				expect(template.data.type, template.id).toBeUndefined();
			}
		},
	);

	it("type-checks each payload against Senly's job data", () => {
		expectTypeOf<
			(typeof WEBHOOK_TEMPLATES)[number]["data"]
		>().toExtend<WebhookJobData>();
		expectTypeOf<
			(typeof PAYMENT_TEMPLATES)[number]["data"]
		>().toExtend<PaymentJobData>();
		expectTypeOf<
			(typeof INVOICE_TEMPLATES)[number]["data"]
		>().toExtend<InvoiceJobData>();
		expectTypeOf<
			(typeof SUBSCRIPTION_TEMPLATES)[number]["data"]
		>().toExtend<SubscriptionJobData>();
		expectTypeOf<
			(typeof EMAIL_TEMPLATES)[number]["data"]
		>().toExtend<EmailJobData>();
		expectTypeOf<
			(typeof TEST_CLOCK_TEMPLATES)[number]["data"]
		>().toExtend<TestClockJobData>();
		expectTypeOf<
			(typeof DISCORD_TEMPLATES)[number]["data"]
		>().toExtend<DiscordJobPayload>();
		expectTypeOf<
			(typeof GITHUB_TEMPLATES)[number]["data"]
		>().toExtend<GithubJobPayload>();
		expectTypeOf<
			(typeof SLACK_TEMPLATES)[number]["data"]
		>().toExtend<SlackJobPayload>();
		expectTypeOf<
			(typeof BETTER_AUTH_TEMPLATES)[number]["data"]
		>().toExtend<BetterAuthJobPayload>();
	});

	it("finds a cloned job's template by its type, else by its name", () => {
		expect(templateForJob("invoice", "anything", { type: "void" })?.id).toBe(
			"void",
		);
		expect(templateForJob("plugin:discord", "revoke", {})?.id).toBe("revoke");
		expect(templateForJob("plugin:slack", "revoke", {})).toBe(undefined);
		expect(templateForJob("payment", "status_poll", { type: "nope" })).toBe(
			undefined,
		);
		expect(templatesForQueue("plugin:unknown")).toEqual([]);
		expect(templatesForQueue(undefined)).toEqual([]);
	});
});
