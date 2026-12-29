import { createProviderRegistry } from "@senly/provider";
import { expect, test } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";

test.each(["+254202345678", "25471***5678", "2547"])(
	"a stored payer %s which cannot identify a Kenyan mobile never prepares a prompt",
	async (phone) => {
		const { payments } = await createProviderRegistry({
			providers: { mobile: testDarajaProvider(darajaFixtureEnv()) },
			mode: "test",
			baseURL: "https://merchant.example/api",
		});
		const quote = {
			sessionId: "session",
			money: { amount: 10_000, currency: "KES" as const },
		};
		const result = await payments.prepare({
			...quote,
			optionId: payments.options(quote)[0]!.id,
			reference: "attempt.with.a.long.reference",
			idempotencyKey: "first",
			payer: { phone },
		});
		expect(result).toMatchObject({
			type: "refused",
			error: { code: "invalid_phone_number" },
		});
	},
);
