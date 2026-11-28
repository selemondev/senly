import { describe, expect, test } from "vitest";

import type {
	LookupInput,
	PaymentProviderAdapter,
	TestOutboundTransferInput,
} from "@/core/payments/contract";
import {
	createEvmTwin,
	createSolanaTwin,
	createTronTwin,
} from "@/core/providers/stablecoins";

const occurredAt = new Date("2031-03-01T09:00:00.000Z");

const twins: readonly [string, (seed?: string) => PaymentProviderAdapter][] = [
	["EVM", (seed) => createEvmTwin({ seed })],
	["Solana", (seed) => createSolanaTwin({ seed })],
	["Tron", (seed) => createTronTwin({ seed })],
];

const lookupOf = (
	twin: PaymentProviderAdapter,
	input: Pick<LookupInput, "network" | "transaction" | "purpose">,
) => {
	if (twin.collect === undefined) throw new Error("the twin has no collect");
	return twin.collect.lookup(
		{ ...input, prior: null, events: [], now: occurredAt },
		new AbortController().signal,
	);
};

describe.each(twins)("%s twin outbound transfers", (_family, create) => {
	const setup = () => {
		const twin = create();
		const network = twin.describe().networks[0];
		if (network === undefined) throw new Error("the twin has no network");
		const asset = network.assets[0];
		if (asset === undefined) throw new Error("the network has no asset");
		const destination =
			create("buyer").describe().networks[0]?.accounts[0] ?? "";
		const script = (extra: Partial<TestOutboundTransferInput> = {}) => {
			if (twin.testTransfers === undefined) {
				throw new Error("the twin cannot script transfers");
			}
			return twin.testTransfers.outbound({
				network: network.id,
				assetId: asset.id,
				destination,
				amount: 7_750_000n,
				occurredAt,
				status: "final",
				...extra,
			});
		};
		return { twin, network, asset, destination, script };
	};

	test("a refund lookup returns the scripted outbound transfer from the merchant account", async () => {
		const { twin, network, asset, script } = setup();
		const scripted = script();
		if (!scripted.ok) throw new Error(scripted.problem);

		const found = await lookupOf(twin, {
			network: network.id,
			transaction: scripted.transaction,
			purpose: "refund",
		});

		expect(scripted.from).toBe(network.accounts[0]);
		expect(found).toMatchObject({
			status: "final",
			transfers: [
				{
					transaction: scripted.transaction,
					assetId: asset.id,
					from: network.accounts[0],
					amount: 7_750_000n,
					occurredAt,
				},
			],
		});
	});

	test("a payment lookup ignores the outbound transfer", async () => {
		const { twin, network, script } = setup();
		const scripted = script();
		if (!scripted.ok) throw new Error(scripted.problem);

		expect(
			await lookupOf(twin, {
				network: network.id,
				transaction: scripted.transaction,
				purpose: "settle",
			}),
		).toMatchObject({ status: "final", transfers: [] });
	});

	test("a pending transfer turns final when scripted again with its transaction", async () => {
		const { twin, network, script } = setup();
		const pending = script({ status: "pending" });
		if (!pending.ok) throw new Error(pending.problem);
		const input = {
			network: network.id,
			transaction: pending.transaction,
			purpose: "refund",
		} as const;
		expect(await lookupOf(twin, input)).toMatchObject({ status: "pending" });

		const final = script({ transaction: pending.transaction });

		expect(final).toMatchObject({ ok: true, transaction: pending.transaction });
		expect(await lookupOf(twin, input)).toMatchObject({
			status: "final",
			transfers: [{ transaction: pending.transaction }],
		});
	});

	test("a reverted transfer looks up as failed", async () => {
		const { twin, network, script } = setup();
		const reverted = script({ status: "reverted" });
		if (!reverted.ok) throw new Error(reverted.problem);

		expect(
			await lookupOf(twin, {
				network: network.id,
				transaction: reverted.transaction,
				purpose: "refund",
			}),
		).toMatchObject({ status: "failed", providerCode: "reverted" });
	});

	test("an unscripted transaction is not found", async () => {
		const { twin, network, script } = setup();
		const other = setup().script();
		if (!other.ok) throw new Error(other.problem);
		script();

		expect(
			await lookupOf(twin, {
				network: network.id,
				transaction: other.transaction,
				purpose: "refund",
			}),
		).toEqual({ status: "not_found" });
	});

	test("refuses an invalid destination, asset, network or transaction", () => {
		const { script } = setup();

		expect(script({ destination: "not-an-address" })).toEqual({
			ok: false,
			problem: "destination",
		});
		expect(script({ assetId: "unknown" })).toEqual({
			ok: false,
			problem: "asset",
		});
		expect(script({ network: "unknown" })).toEqual({
			ok: false,
			problem: "network",
		});
		expect(script({ transaction: "not-a-transaction" })).toEqual({
			ok: false,
			problem: "transaction",
		});
	});
});
