import { afterEach, describe, expect, it } from "vitest";

import { parseC2BCallbackBody } from "@/core/providers/daraja/contracts";
import {
	formatDarajaTimestamp,
	parseDarajaDateTime,
	parseDarajaTimestamp,
} from "@/core/providers/daraja/time";

const ORIGINAL_TZ = process.env.TZ;
// Node reads TZ on every Date call, so each zone below is a different host.
const HOST_ZONES = ["UTC", "America/New_York", "Africa/Nairobi", "Asia/Tokyo"];

// 12:17:00 on a Nairobi clock is 09:17:00 UTC.
const NAIROBI_NOON_17 = Date.UTC(2026, 0, 3, 9, 17, 0);

afterEach(() => {
	process.env.TZ = ORIGINAL_TZ;
});

describe.each(HOST_ZONES)("Daraja time on a host in %s", (zone) => {
	it("reads TransTime as Nairobi time", () => {
		process.env.TZ = zone;
		expect(parseDarajaTimestamp("20260103121700")).toBe(NAIROBI_NOON_17 / 1000);
	});

	it("writes timestamps on the Nairobi clock and reads them back to the same instant", () => {
		process.env.TZ = zone;
		expect(formatDarajaTimestamp(NAIROBI_NOON_17)).toBe("20260103121700");
		// 22:30 UTC is already the next day in Nairobi.
		expect(formatDarajaTimestamp(Date.UTC(2026, 11, 31, 22, 30, 5))).toBe(
			"20270101013005",
		);
		expect(parseDarajaTimestamp(formatDarajaTimestamp(NAIROBI_NOON_17))).toBe(
			NAIROBI_NOON_17 / 1000,
		);
	});

	it("dates a C2B confirmation by Nairobi time", () => {
		process.env.TZ = zone;
		const parsed = parseC2BCallbackBody({
			TransactionType: "Pay Bill",
			TransID: "SLX1XQ4DJQ",
			TransTime: "20260103121700",
			TransAmount: "1200",
			BusinessShortCode: "600984",
			BillRefNumber: "ACME",
			InvoiceNumber: "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: "254711000273",
			FirstName: "Nathan",
		});
		expect(parsed.transaction_at).toBe(NAIROBI_NOON_17 / 1000);
	});

	it("reads a zoneless pull trxDate as Nairobi time and keeps an explicit zone", () => {
		process.env.TZ = zone;
		expect(parseDarajaDateTime("2026-01-03 12:17:00")).toBe(NAIROBI_NOON_17);
		expect(parseDarajaDateTime("20260103121700")).toBe(NAIROBI_NOON_17);
		expect(parseDarajaDateTime("2026-01-03T09:17:00Z")).toBe(NAIROBI_NOON_17);
		expect(parseDarajaDateTime("2026-01-03T12:17:00+03:00")).toBe(
			NAIROBI_NOON_17,
		);
		expect(parseDarajaDateTime("not a date")).toBeNull();
	});
});

it("refuses a TransTime that is not 14 digits", () => {
	expect(() => parseDarajaTimestamp("2026-01-03")).toThrow(
		"Invalid Daraja timestamp",
	);
});
