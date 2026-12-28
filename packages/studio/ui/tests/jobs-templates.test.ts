import { describe, expect, expectTypeOf, it } from "vitest";

import type { betterAuth } from "@/core/plugins/better-auth";
import type { discord } from "@/core/plugins/discord";
import type { DiscordJobPayload } from "@/core/plugins/discord/types";
import type { github } from "@/core/plugins/github";
import type { GithubJobPayload } from "@/core/plugins/github/types";
import type { slack } from "@/core/plugins/slack";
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

type CoreJobs = {
	webhook: WebhookJobData;
	payment: PaymentJobData;
	invoice: InvoiceJobData;
	subscription: SubscriptionJobData;
	email: EmailJobData;
	testClock: TestClockJobData;
};

type PluginJobs = {
	"plugin:discord": ReturnType<ReturnType<typeof discord>["jobs"]>;
	"plugin:github": ReturnType<ReturnType<typeof github>["jobs"]>;
	"plugin:slack": ReturnType<ReturnType<typeof slack>["jobs"]>;
	"plugin:betterAuth": ReturnType<ReturnType<typeof betterAuth>["jobs"]>;
};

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
	it("offers each core job type and each bundled plugin queue", () => {
		expectTypeOf<keyof typeof JOB_TEMPLATES>().toEqualTypeOf<
			keyof CoreJobs | keyof PluginJobs
		>();
		expectTypeOf<{
			[K in keyof CoreJobs]: (typeof JOB_TEMPLATES)[K][number]["data"]["type"];
		}>().toEqualTypeOf<{
			[K in keyof CoreJobs]: CoreJobs[K]["type"];
		}>();
		expectTypeOf<{
			[K in keyof PluginJobs]: (typeof JOB_TEMPLATES)[K][number]["name"];
		}>().toEqualTypeOf<{
			[K in keyof PluginJobs]: keyof PluginJobs[K];
		}>();
	});

	it("gives every template a JSON object payload that survives a round trip", () => {
		for (const [queue, templates] of Object.entries(JOB_TEMPLATES)) {
			expect(templates.length, queue).toBeGreaterThan(0);
			for (const template of templates) {
				expect(isPlainObject(template.data), template.id).toBe(true);
				if (queue.startsWith("plugin:")) {
					expect(template.data).not.toHaveProperty("type");
				} else {
					expect(template.data).toHaveProperty("type", template.id);
				}
				expect(JSON.parse(JSON.stringify(template.data))).toEqual(
					template.data,
				);
				expect(template.name.trim(), template.id).not.toBe("");
			}
			const ids = templates.map((template) => template.id);
			expect(new Set(ids).size, `${queue} ids are unique`).toBe(ids.length);
		}
	});

	it("names email jobs the way the email queue does", () => {
		for (const template of EMAIL_TEMPLATES) {
			expect(template.name).toBe(`email:${template.data.type}`);
		}
	});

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
