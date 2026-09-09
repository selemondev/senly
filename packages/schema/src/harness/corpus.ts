/**
 * The regression corpus.
 *
 * Every input that has ever produced a failure is stored here as JSON and
 * replayed on every run, permanently. No bug is closed until its case is in the
 * corpus. Entries record observed behavior rather than desired behavior, so a
 * behavior change fails loudly. That is how the corpus detects fixes and
 * regressions.
 *
 * Entries are plain data, so captured cases replay against later builders. The
 * adjacent `corpus/*.json` directory is the complete store.
 */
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

/** What the entry asserts about the recorded spec. */
export type CorpusExpectation =
	/** `buildSchema` throws, and the message contains `contains`. */
	| { kind: "compile_throws"; contains: string }
	/** `buildSchema` succeeds. */
	| { kind: "compiles" }
	/** A generator throws for `dialect`, message containing `contains`. */
	| { kind: "generate_throws"; dialect: Dialect; contains: string }
	/** The emitted DDL for `dialect` contains `contains`. */
	| { kind: "emits"; dialect: Dialect; contains: string }
	/** The emitted trigger DDL for `dialect` contains `contains`. */
	| { kind: "emits_trigger"; dialect: Dialect; contains: string }
	/** The emitted DDL for `dialect` does NOT contain `contains`. */
	| { kind: "omits"; dialect: Dialect; contains: string }
	/** `checkSchema` reports exactly these invariant ids (as a superset check). */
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
	return files
		.sort()
		.map(
			(name) =>
				JSON.parse(readFileSync(join(CORPUS_DIR, name), "utf8")) as CorpusEntry,
		);
};

export interface CorpusFailure {
	id: string;
	expectation: CorpusExpectation;
	actual: string;
}

const messageOf = (error: unknown): string =>
	String((error as Error)?.message ?? error);

/**
 * Replay one entry.
 *
 * Returns the expectations that no longer hold. An empty array means the case
 * still behaves exactly as recorded.
 */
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

/**
 * Add a case to the corpus.
 *
 * Called by hand when a property run finds something, after shrinking. The
 * filename is the id so a duplicate id overwrites rather than accumulating.
 */
export const saveEntry = (entry: CorpusEntry): string => {
	const path = join(CORPUS_DIR, `${entry.id}.json`);
	writeFileSync(path, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
	return path;
};
