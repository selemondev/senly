import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";

import { createDemo } from "./demo-provider";

async function checkDemo() {
	const { demo, sandbox } = createDemo();
	const secret = randomBytes(32).toString("hex");
	const settings = new Map([
		["DEMO_ACCOUNT_ID", sandbox.account],
		["DEMO_WEBHOOK_SECRET", secret],
	]);
	const provider = await demo().connect({
		mode: "test",
		baseURL: "https://shop.example/api/billing",
		readEnv: (name) => settings.get(name),
	});

	const input = {
		method: "card",
		reference: "order-42",
		idempotencyKey: "attempt-42",
		money: { amount: 150000, currency: "KES" },
		payer: { email: "buyer@example.com" },
	} as const;

	const signal = AbortSignal.timeout(5000);
	const { collect } = provider;
	if (!collect) throw new Error("This provider cannot collect payments.");

	const start = await collect.send(input, signal);
	assert.equal(start.type, "started");
	console.log(start.type, start.providerReference);

	const lookup = {
		reference: input.reference,
		providerReference: start.providerReference,
	};
	const pending = await collect.query(lookup, signal);
	assert.equal(pending.status, "pending");
	console.log(pending.status);

	sandbox.confirm(input.reference, "txn-42", new Date());
	const receipt = await collect.query(lookup, signal);
	assert.equal(receipt.status, "succeeded");
	assert.deepEqual(receipt.money, input.money);
	assert.equal(receipt.account, sandbox.account);
	assert.equal(receipt.channel, input.method);
	console.log(receipt.status, receipt.transactionId);
}

checkDemo().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
