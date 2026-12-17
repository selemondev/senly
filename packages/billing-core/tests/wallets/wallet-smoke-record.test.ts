import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

type SmokeResult = "passed" | "failed";

type DesktopRun = {
	wallet: string;
	walletVersion: string | null;
	browser: string | null;
	network: string | null;
	date: string | null;
	result: SmokeResult | null;
	notes: string | null;
};

type PhoneRun = Omit<DesktopRun, "wallet"> & {
	wallet: string;
	system: "iOS" | "Android";
	systemVersion: string | null;
	run: string;
};

type SmokeRecord = {
	desktop: readonly DesktopRun[];
	phone: readonly PhoneRun[];
};

type Verification =
	| { status: "verified" }
	| { status: "not_verified"; reason: string };

const WALLETS = ["MetaMask", "Coinbase Wallet", "Rabby"];
const PHONE_RUNS = [
	"Open in MetaMask",
	"Send from a wallet on this phone",
	"Another wallet through WalletConnect by link, with MetaMask",
	"WalletConnect by QR from a desktop browser with no extension",
	"Page reload while in the wallet, on a WalletConnect run",
];

const record: SmokeRecord = JSON.parse(
	readFileSync(new URL("./wallet-smoke-record.json", import.meta.url), "utf8"),
);

function verification(
	run: DesktopRun & { systemVersion?: string | null },
): Verification {
	if (run.date === null)
		return { status: "not_verified", reason: "no dated run is recorded" };
	if (!/^\d{4}-\d{2}-\d{2}$/.test(run.date))
		return { status: "not_verified", reason: "the date is not YYYY-MM-DD" };
	if (run.walletVersion === null)
		return { status: "not_verified", reason: "the wallet version is missing" };
	if (run.systemVersion === null)
		return {
			status: "not_verified",
			reason: "the phone system version is missing",
		};
	if (run.result !== "passed")
		return { status: "not_verified", reason: "the run did not pass" };
	return { status: "verified" };
}

describe("wallet smoke record", () => {
	it("holds one desktop testnet entry per wallet", () => {
		expect(record.desktop.map((run) => run.wallet)).toEqual(WALLETS);
	});

	it("holds every phone run on iOS and Android", () => {
		for (const system of ["iOS", "Android"]) {
			expect(
				record.phone
					.filter((run) => run.system === system)
					.map((run) => run.run),
			).toEqual(PHONE_RUNS);
		}
	});

	it("reports every entry without a dated passing run as not verified, with the reason", () => {
		const report = [...record.desktop, ...record.phone].map(verification);
		for (const [index, entry] of report.entries()) {
			const run = [...record.desktop, ...record.phone][index]!;
			if (entry.status === "verified") {
				expect(run.result).toBe("passed");
				expect(run.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
				expect(run.walletVersion).not.toBeNull();
			} else {
				expect(entry.reason.length).toBeGreaterThan(0);
			}
		}
		expect(
			verification({
				wallet: "Rabby",
				walletVersion: null,
				browser: null,
				network: null,
				date: null,
				result: null,
				notes: null,
			}),
		).toEqual({ status: "not_verified", reason: "no dated run is recorded" });
		expect(
			verification({
				wallet: "MetaMask",
				walletVersion: "13.2.0",
				browser: "Chrome 142",
				network: "base-sepolia",
				date: "2026-11-27",
				result: "passed",
				notes: null,
				systemVersion: null,
			}),
		).toEqual({
			status: "not_verified",
			reason: "the phone system version is missing",
		});
	});
});
