import { SchemaMigratingError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import {
	LossyDecimalError,
	refuseLossyDecimals,
} from "@/core/context/schema-guard";
import { startOnceSchemaServes } from "@/core/context/serving-gate";
import type { SqlReader } from "@/core/db/adapters/get-adapter";

const readerReturning = (
	value: string | number | bigint | null,
): SqlReader => ({
	dialect: "postgres",
	rows: async () => [{ value }],
});

describe("refuseLossyDecimals", () => {
	it("passes when the pool reads the 38-digit literal back as the same string", async () => {
		await expect(
			refuseLossyDecimals(
				readerReturning("12345678901234567890123456789012345678"),
			),
		).resolves.toBeUndefined();
	});

	it.each([
		[1.2345678901234568e37, "the number 1.2345678901234568e+37"],
		[
			12345678901234567890123456789012345678n,
			"the bigint 12345678901234567890123456789012345678",
		],
		[null, "null"],
		[
			"12345678901234567000000000000000000000",
			'the string "12345678901234567000000000000000000000"',
		],
	])(
		"refuses when the pool reads the literal back as %s",
		async (value, named) => {
			await expect(
				refuseLossyDecimals(readerReturning(value)),
			).rejects.toMatchObject({
				name: "LossyDecimalError",
				message: `The database pool read the 38-digit value 12345678901234567890123456789012345678 back as ${named}; decimal columns must reach Senly as strings. Remove any custom pg NUMERIC (type 1700) parser and the mysql2 \`decimalNumbers\` option.`,
			});
		},
	);
});

describe("a start held by the schema guard", () => {
	it("fails with the decimal refusal instead of holding when the next attempt finds a lossy pool", async () => {
		const attempts = [
			new SchemaMigratingError({
				since: "2026-11-23T10:00:00.000Z",
				target: null,
			}),
			new LossyDecimalError("the number 1.2345678901234568e+37"),
		];
		const recheckFailures: Error[] = [];

		const { context } = startOnceSchemaServes(
			async () => {
				throw attempts.shift();
			},
			1,
			{
				held: () => {},
				recheckFailed: (error) => recheckFailures.push(error),
				released: () => {},
			},
		);

		await expect(context).rejects.toMatchObject({
			name: "LossyDecimalError",
		});
		expect(recheckFailures).toEqual([]);
	});
});
