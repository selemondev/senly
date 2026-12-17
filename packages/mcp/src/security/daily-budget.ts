import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";

import { z } from "zod";

import { totalPerCurrency, type MonetaryAmount } from "./policy-gate";

const configuration = z.strictObject({
	principal: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
	file: z
		.string()
		.refine(isAbsolute, "Use an absolute path to a persistent budget file."),
	limits: z
		.record(z.string().regex(/^[A-Z]{3}$/), z.number().int().nonnegative())
		.refine((limits) => Object.keys(limits).length > 0),
});
export type DailyBudgetOptions = z.input<typeof configuration>;

const schema = `
CREATE TABLE IF NOT EXISTS authorizations(
 principal TEXT NOT NULL, key_hash TEXT NOT NULL, day TEXT NOT NULL,
 currency TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount >= 0),
 PRIMARY KEY(principal, key_hash, currency)
) STRICT;
CREATE INDEX IF NOT EXISTS authorization_window ON authorizations(principal, day, currency);`;

// This is a gross authorization budget. A committed authorization is
// consumed even if the process stops before learning the remote outcome.
export class DailyBudget {
	private readonly config: DailyBudgetOptions;
	constructor(
		options: DailyBudgetOptions,
		private readonly clock: () => Date = () => new Date(),
	) {
		this.config = configuration.parse(options);
	}
	async reserve(
		key: string,
		impacts: readonly MonetaryAmount[],
	): Promise<string | null> {
		const totals = totalPerCurrency(impacts);
		if (!key.trim() || !totals?.size)
			return "A daily budget requires a key and a known monetary impact.";
		const { principal, file, limits } = this.config;
		const digest = createHash("sha256").update(key).digest("hex");
		try {
			const { DatabaseSync } = await import("node:sqlite");
			// Provision explicitly so a missing mount cannot silently reset a budget.
			if (!statSync(file).isFile()) throw new Error("Missing budget file.");
			const db = new DatabaseSync(file);
			try {
				db.exec(
					"PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE",
				);
				db.exec(schema);
				const day = this.clock().toISOString().slice(0, 10);
				const prior = db
					.prepare(
						"SELECT day FROM authorizations WHERE principal=? AND key_hash=? LIMIT 1",
					)
					.get(principal, digest);
				if (prior)
					return "This idempotency key was already authorized. Check the original outcome before issuing another request.";
				const spent = db.prepare(
					"SELECT coalesce(sum(amount),0) AS amount FROM authorizations WHERE principal=? AND day=? AND currency=?",
				);
				const insert = db.prepare(
					"INSERT INTO authorizations(principal,key_hash,day,currency,amount) VALUES(?,?,?,?,?)",
				);
				for (const [currency, amount] of totals) {
					const cap = limits[currency];
					if (cap === undefined) return "No daily budget for " + currency + ".";
					const used = z
						.number()
						.int()
						.nonnegative()
						.parse(spent.get(principal, day, currency)?.amount);
					if (amount > cap - used)
						return (
							"Daily authorization budget exceeded for " +
							currency +
							" on " +
							day +
							" UTC."
						);
					insert.run(principal, digest, day, currency, amount);
				}
				db.exec("COMMIT");
				return null;
			} finally {
				// Closing rolls back any partial reservation, including a refused currency.
				db.close();
			}
		} catch {
			return "Daily budget storage is unavailable. No request was sent.";
		}
	}
}
