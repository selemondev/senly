// Entries record observed behavior, not desired behavior, so any behavior change fails loudly.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { generateSQL } from "@/engine/generators/sql";
import { generateTriggers } from "@/engine/generators/triggers";
import type { Dialect } from "@/engine/ir";
import { checkSchema } from "@/harness/invariants";
import type { SchemaSpec } from "@/harness/spec";
import { materialize } from "@/harness/spec";

export const CORPUS_DIR = join(
	dirname(fileURLToPath(import.meta.url)),
	"corpus",
);

export type CorpusExpectation =
	| { kind: "compile_throws"; contains: string }
	| { kind: "compiles" }
	| { kind: "generate_throws"; dialect: Dialect; contains: string }
	| { kind: "emits"; dialect: Dialect; contains: string }
	| { kind: "emits_trigger"; dialect: Dialect; contains: string }
	| { kind: "omits"; dialect: Dialect; contains: string }
	/** `checkSchema` must report at least these invariant ids. */
	| { kind: "violates"; invariants: string[] };

export interface CorpusEntry {
	/** Stable, filename-safe. */
	id: string;
	/** Known-finding identifier, or `regression` for a compiler regression. */
	finding: string;
	/** ISO date the case was first captured. */
	discovered: string;
	/** Why this input matters, in one or two sentences. */
	note: string;
	/** The seed it was found from, when it came out of a property run. */
	seed?: number;
	spec: SchemaSpec;
	expectations: CorpusExpectation[];
}

export const loadCorpus = (): CorpusEntry[] => {
	let files: string[];
	try {
		files = readdirSync(CORPUS_DIR).filter((name) => name.endsWith(".json"));
	} catch {
		return [];
	}
	return files.sort().map((name) => {
		// SAFETY: corpus fixtures in CORPUS_DIR are JSON files written exclusively by saveEntry from CorpusEntry.
		return JSON.parse(
			readFileSync(join(CORPUS_DIR, name), "utf8"),
		) as CorpusEntry;
	});
};

export interface CorpusFailure {
	id: string;
	expectation: CorpusExpectation;
	actual: string;
}

const messageOf = (cause: unknown): string =>
	cause instanceof Error ? cause.message : String(cause);

/** Returns the expectations that no longer hold; empty means the case behaves as recorded. */
export const replay = (entry: CorpusEntry): CorpusFailure[] => {
	const failures: CorpusFailure[] = [];
	const fail = (expectation: CorpusExpectation, actual: string): void => {
		failures.push({ id: entry.id, expectation, actual });
	};

	let compiled: ReturnType<typeof materialize> | undefined;
	let compileError: unknown;
	try {
		compiled = materialize(entry.spec);
	} catch (error) {
		compileError = error;
	}

	for (const expectation of entry.expectations) {
		switch (expectation.kind) {
			case "compile_throws": {
				if (!compileError) {
					fail(expectation, "buildSchema now succeeds");
				} else if (!messageOf(compileError).includes(expectation.contains)) {
					fail(expectation, messageOf(compileError));
				}
				break;
			}
			case "compiles": {
				if (compileError) fail(expectation, messageOf(compileError));
				break;
			}
			case "violates": {
				if (!compiled) {
					fail(expectation, `did not compile: ${messageOf(compileError)}`);
					break;
				}
				const reported = new Set(
					checkSchema(compiled).map((violation) => violation.id),
				);
				const missing = expectation.invariants.filter(
					(id) => !reported.has(id),
				);
				if (missing.length > 0) {
					fail(
						expectation,
						`no longer violates ${missing.join(", ")}; reported: ${[...reported].join(", ") || "<none>"}`,
					);
				}
				break;
			}
			case "generate_throws":
			case "emits":
			case "omits":
			case "emits_trigger": {
				if (!compiled) {
					fail(expectation, `did not compile: ${messageOf(compileError)}`);
					break;
				}
				let sql: string | undefined;
				let error: unknown;
				try {
					sql = (
						expectation.kind === "emits_trigger"
							? generateTriggers({
									dialect: expectation.dialect,
									schema: compiled,
								})
							: generateSQL({ dialect: expectation.dialect, schema: compiled })
					).sql.join("\n");
				} catch (thrown) {
					error = thrown;
				}
				if (expectation.kind === "generate_throws") {
					if (!error) fail(expectation, "generation now succeeds");
					else if (!messageOf(error).includes(expectation.contains)) {
						fail(expectation, messageOf(error));
					}
					break;
				}
				if (error) {
					fail(expectation, `generation threw: ${messageOf(error)}`);
					break;
				}
				const present = (sql ?? "").includes(expectation.contains);
				if (expectation.kind === "omits" ? present : !present) {
					fail(
						expectation,
						expectation.kind === "omits"
							? `"${expectation.contains}" is now emitted`
							: `"${expectation.contains}" is no longer emitted`,
					);
				}
				break;
			}
			default: {
				const unhandled: never = expectation;
				throw new Error(`unhandled expectation ${JSON.stringify(unhandled)}`);
			}
		}
	}
	return failures;
};

/** The filename is the id, so saving a duplicate id overwrites it. */
export const saveEntry = (entry: CorpusEntry): string => {
	const path = join(CORPUS_DIR, `${entry.id}.json`);
	writeFileSync(path, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
	return path;
};
