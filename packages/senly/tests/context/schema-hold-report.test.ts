import { SchemaMigratingError } from "@senly/errors";
import { createAppLogger, initRuntimeLogger } from "@senly/logger";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { schemaHoldReport } from "@/core/context/serving-gate";

describe("schemaHoldReport", () => {
	beforeEach(async () => {
		await initRuntimeLogger("schema-hold", { silent: true });
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	test("prints the held start once at warn and the release at info while structured logs are silent", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const info = vi.spyOn(console, "log").mockImplementation(() => {});
		const report = schemaHoldReport(createAppLogger());

		report.held(
			new SchemaMigratingError({
				since: "2026-11-21T08:00:00.000Z",
				target: "1.4.0",
			}),
		);
		report.released();

		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0]?.[0])).toMatch(
			/WARN.*senly migrate has not finished: the database has been migrating since 2026-11-21T08:00:00\.000Z to 1\.4\.0/,
		);
		expect(info).toHaveBeenCalledTimes(1);
		expect(String(info.mock.calls[0]?.[0])).toMatch(
			/INFO.*The stored schema version matches this build; Senly finished starting\./,
		);
	});

	test("prints a failed recheck at error", () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		schemaHoldReport(createAppLogger()).recheckFailed(
			new Error('column "migrating_since" does not exist'),
		);

		expect(error).toHaveBeenCalledTimes(1);
		expect(String(error.mock.calls[0]?.[0])).toMatch(
			/ERROR.*Senly could not recheck the stored schema version: column "migrating_since" does not exist/,
		);
	});
});
