import { setDefaultTimeout } from "bun:test";

import { afterAll, beforeAll, beforeEach, expect } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { MigratedEngine } from "@/test-support/migrated-database";

import { startStkHarness, type StkHarness } from "./stk-harness";

export function callbackFixture(engine: MigratedEngine = "postgres:16") {
	setDefaultTimeout(60_000);
	let merchant: StkHarness;
	beforeAll(async () => {
		merchant = await startStkHarness(engine);
	}, 300_000);
	afterAll(async () => {
		await merchant?.teardown();
	}, 60_000);
	beforeEach(async () => {
		await merchant.reset();
	});
	return () => merchant;
}

export async function requestPrompt(
	h: StkHarness,
	phone: string,
	checkoutRequestId: string,
) {
	const id = await h.createIntent(phone);
	await h.confirm(id);
	h.pushPlans.push({ kind: "accept", checkoutRequestId });
	await h.runInitiations();
	expect(await h.attemptsOf(id)).toMatchObject([
		{ status: "PENDING", provider_reference: checkoutRequestId },
	]);
	return id;
}

export async function expectNoCapture(h: StkHarness, id: string) {
	expect((await h.intentOf(id)).amount_received).toBe(0);
	expect(
		await h.db.select("ledger_entries", {
			source_type: "payment_intent",
			source_id: stripPrefix(id),
		}),
	).toEqual([]);
	expect(
		await h.db.select("events", {
			type: "payment_intent.succeeded",
			object_id: stripPrefix(id),
		}),
	).toEqual([]);
}
