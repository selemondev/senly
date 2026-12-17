import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

describe.skipIf(skip !== null)(
	"webhook endpoint URL length (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		test("creating a webhook endpoint with a 601-character URL is refused with 400 VALIDATION_ERROR", async () => {
			const prefix = "https://hooks.example.com/senly/";
			const url = `${prefix}${"a".repeat(601 - prefix.length)}`;
			expect(url).toHaveLength(601);

			const created = await app.request<{
				error?: { code: string; param?: string };
			}>("POST", "/webhook-endpoints", {
				url,
				enabled_events: ["invoice.paid"],
				api_version: "2026-11-26",
			});

			expect([created.status, created.json.error?.code]).toEqual([
				400,
				"VALIDATION_ERROR",
			]);
		}, 60_000);
	},
);
