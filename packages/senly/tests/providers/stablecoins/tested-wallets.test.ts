import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { EVM_NETWORKS } from "@/core/providers/stablecoins/registry";

type TestedWalletEntry = {
	network: string;
	wallet: string;
	walletVersion: string | null;
	date: string | null;
	qrShowsToken: boolean | null;
	qrShowsAmountWithSixDecimals: boolean | null;
	qrShowsMerchantAsRecipient: boolean | null;
};

type TestedWalletsRecord = {
	wallets: readonly string[];
	entries: readonly TestedWalletEntry[];
};

type VerifiableNetwork = { id: string; payment_uri_verified: boolean };

const record: TestedWalletsRecord = JSON.parse(
	readFileSync(new URL("./tested-wallets.json", import.meta.url), "utf8"),
);

const passes = (entry: TestedWalletEntry) =>
	entry.walletVersion !== null &&
	entry.date !== null &&
	entry.qrShowsToken === true &&
	entry.qrShowsAmountWithSixDecimals === true &&
	entry.qrShowsMerchantAsRecipient === true;

function unprovenPaymentUris(
	networks: readonly VerifiableNetwork[],
	tested: TestedWalletsRecord,
): string[] {
	return networks
		.filter((network) => network.payment_uri_verified)
		.flatMap((network) =>
			tested.wallets
				.filter(
					(wallet) =>
						!tested.entries.some(
							(entry) =>
								entry.network === network.id &&
								entry.wallet === wallet &&
								passes(entry),
						),
				)
				.map((wallet) => `${network.id}: ${wallet}`),
		);
}

const remoteNetworks = EVM_NETWORKS.filter((network) => !network.local);

describe("stablecoin tested-wallets record", () => {
	it("lists MetaMask, Coinbase Wallet and Rabby for every EVM network", () => {
		expect(record.wallets).toEqual(["MetaMask", "Coinbase Wallet", "Rabby"]);
		for (const network of remoteNetworks) {
			expect(
				record.entries
					.filter((entry) => entry.network === network.id)
					.map((entry) => entry.wallet),
			).toEqual(record.wallets);
		}
	});

	it("backs every network with payment_uri_verified by a passing QR scan in every listed wallet", () => {
		expect(unprovenPaymentUris(EVM_NETWORKS, record)).toEqual([]);
	});

	it("refuses payment_uri_verified on a network whose wallets have no passing QR scan", () => {
		expect(
			unprovenPaymentUris([{ id: "base", payment_uri_verified: true }], record),
		).toEqual(["base: MetaMask", "base: Coinbase Wallet", "base: Rabby"]);
		const scanned = record.entries.map((entry) =>
			entry.network === "base"
				? {
						...entry,
						walletVersion: "1.0.0",
						date: "2026-11-27",
						qrShowsToken: true,
						qrShowsAmountWithSixDecimals: true,
						qrShowsMerchantAsRecipient: entry.wallet !== "Rabby",
					}
				: entry,
		);
		expect(
			unprovenPaymentUris([{ id: "base", payment_uri_verified: true }], {
				...record,
				entries: scanned,
			}),
		).toEqual(["base: Rabby"]);
	});
});
