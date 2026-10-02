import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

// A failed run must show its reason here: the mutation toast is off for runs (`meta.surface` in lib/queries.ts).
import type {
	StatementResult,
	WritePreview,
} from "../../src/lanes/database/contract";
import { ConnectorError } from "../src/lib/connector";
import {
	createDatabaseClient,
	DatabaseLaneError,
} from "../src/lib/database-client";
import {
	sheetPreview,
	WritePreviewList,
} from "../src/routes/database/console/confirm";
import { QueryResults } from "../src/routes/database/console/results";
import { consoleRunError } from "../src/routes/database/errors";

const IDLE = "Nothing has run yet. Results appear here.";

/** The row cap's notice, whole: the sentence a `rows` truncation may not lose. */
const ROW_CAP_NOTICE =
	"Showing the first 500 rows — the console stops there. There are more rows than these; this is a cap, not the size of the result.";

const cells = (count: number): StatementResult["rows"] =>
	Array.from({ length: count }, (_unused, row) => [`row ${row}`]);

/** React escapes apostrophes, so the markup is read back unescaped and the copy can be quoted as written. */
const panel = (patch: Partial<StatementResult>): string =>
	renderToStaticMarkup(
		<QueryResults
			result={{
				statements: [
					{
						index: 0,
						startLine: 1,
						endLine: 1,
						sql: "select body from console_notes",
						kind: "rows",
						columns: ["body"],
						rows: cells(1),
						rowCount: 1,
						truncated: false,
						tookMs: 3.5,
						...patch,
						columnTypes:
							patch.columnTypes ?? (patch.columns ?? ["body"]).map(() => null),
					},
				],
				totalMs: 4,
			}}
			error={null}
			running={false}
		/>,
	).replaceAll("&#x27;", "'");

/** Renders a rejection the way the page maps it (`consoleRunError`) under the editor. */
const surface = (rejection: Error | null): string =>
	renderToStaticMarkup(
		<QueryResults
			result={null}
			error={consoleRunError(rejection)}
			running={false}
		/>,
	);

describe("QueryResults, when the run failed before the lane answered", () => {
	it("says the connector stopped answering", () => {
		const markup = surface(
			new ConnectorError(
				"unreachable",
				"No connector answered at http://127.0.0.1:4983.",
			),
		);

		expect(markup).toContain("The connector stopped answering");
		expect(markup).not.toContain(IDLE);
	});

	it("says the pairing token is stale", () => {
		const markup = surface(
			new ConnectorError(
				"unauthorized",
				"The connector rejected the pairing token.",
				401,
			),
		);

		expect(markup).toContain("The pairing token is stale");
		expect(markup).not.toContain(IDLE);
	});

	it("says the origin was refused", () => {
		const markup = surface(
			new ConnectorError(
				"forbidden",
				"The connector rejected this page's origin.",
				403,
			),
		);

		expect(markup).toContain("This origin is not allowed");
		expect(markup).not.toContain(IDLE);
	});

	it("says the answer was not one this build understands", () => {
		const markup = surface(
			new ConnectorError("protocol", "Connector returned 502 for /query."),
		);

		expect(markup).toContain("Unexpected connector response");
		expect(markup).not.toContain(IDLE);
	});

	// `post` parses a 2xx body after the status checks, so a non-JSON 200 rejects with the parser's own error.
	it("still shows an error the client did not classify", () => {
		const markup = surface(new SyntaxError("Unexpected end of JSON input"));

		expect(markup).toContain("Something went wrong");
		expect(markup).toContain("Unexpected end of JSON input");
		expect(markup).not.toContain(IDLE);
	});

	// `invalid_query` reads as about the typed statement only if the lane error is still retyped (errors.tsx `CONSOLE_COPY`).
	it("keeps the console's reading of a lane refusal", () => {
		const markup = surface(
			new DatabaseLaneError(
				"invalid_query",
				"This query is longer than the console accepts.",
				400,
			),
		);

		expect(markup).toContain("The lane refused this query");
		expect(markup).toContain("This query is longer than the console accepts.");
	});

	it("keeps the idle sentence for the run that has not happened", () => {
		expect(surface(null)).toContain(IDLE);
	});
});

describe("QueryResults, when the lane stopped a statement short", () => {
	it("reads the row cap as a row cap", () => {
		const markup = panel({
			rows: cells(500),
			rowCount: 500,
			truncated: true,
			truncatedBy: "rows",
		});

		expect(markup).toContain("500+ rows");
		expect(markup).toContain("capped at 500");
		expect(markup).toContain(ROW_CAP_NOTICE);
	});

	// The 8 MiB budget stops a `bytea` page well inside the row cap, and its fix is one the row-cap copy doesn't name.
	it("sends a byte-budget truncation at the projection, not at the rows", () => {
		const markup = panel({
			sql: "select payload from console_blobs",
			columns: ["payload"],
			rows: cells(20),
			rowCount: 20,
			truncated: true,
			truncatedBy: "bytes",
		});

		expect(markup).toContain("8 MiB budget");
		expect(markup).toContain("too large to carry");
		expect(markup).toContain(
			"a narrower projection — the widest column dropped",
		);
		expect(markup).not.toContain("capped at");
		expect(markup).not.toContain("There are more rows");
		expect(markup).not.toContain("a cap, not the size of the result");
	});

	// Text EXPLAIN has no row cap, so only the budget stops it, and what's lost are plan lines.
	it("talks about plan lines, not rows, for a stopped text plan", () => {
		const markup = panel({
			sql: "explain (analyze, buffers) select body from console_notes",
			columns: ["QUERY PLAN"],
			rows: cells(1204),
			rowCount: 1204,
			truncated: true,
			truncatedBy: "bytes",
		});

		expect(markup).toContain("1,204+ plan lines");
		expect(markup).toContain(
			"plan lines that fit the run's 8 MiB budget — the plan stops there",
		);
		expect(markup).toContain("planning and execution times");
		expect(markup).not.toContain("+ rows");
		expect(markup).not.toContain("capped at");
	});

	// `truncatedBy` is optional on the wire, so with no cause the panel prescribes no fix.
	it("names no cause when the answer did not carry one", () => {
		const markup = panel({
			rows: cells(20),
			rowCount: 20,
			truncated: true,
		});

		expect(markup).toContain("incomplete");
		expect(markup).toContain("does not say which limit stopped it");
		expect(markup).not.toContain("capped at");
		expect(markup).not.toContain("narrower projection");
		expect(markup).not.toContain("There are more rows");
	});
	// The budget is per run, so a late statement can come back empty; that must not read as "matched nothing".
	it("does not tell the reader a stopped plan came back empty", () => {
		const markup = panel({
			sql: "explain analyze select * from customers",
			columns: ["QUERY PLAN"],
			rows: [],
			rowCount: 0,
			truncated: true,
			truncatedBy: "bytes",
		});

		expect(markup).toContain("0+ plan lines");
		expect(markup).toContain("cut off before anything came through");
		expect(markup).toContain("Export these plan lines");
		expect(markup).not.toContain("returned no rows");
		expect(markup).not.toContain("these rows");
		expect(markup).not.toContain("+ rows");
	});

	it("leaves the export control's own wording in rows for a byte-stopped table", () => {
		const markup = panel({
			sql: "select payload from console_blobs",
			columns: ["payload"],
			rows: cells(8),
			rowCount: 8,
			truncated: true,
			truncatedBy: "bytes",
		});

		expect(markup).toContain("Export these rows");
		expect(markup).not.toContain("capped");
	});
});

describe("QueryResults, when the statement came back whole", () => {
	it("still reads an empty result as an empty result", () => {
		const markup = panel({ rows: [], rowCount: 0 });

		expect(markup).toContain("No rows");
		expect(markup).toContain("This statement returned no rows.");
		expect(markup).toContain("Export these rows");
		expect(markup).not.toContain("cut off");
	});
});

const PREVIEW: WritePreview = {
	statements: [
		{
			index: 0,
			kind: "update",
			tables: ["customers"],
			sql: "update customers\nset tier = 'gold'\nwhere id = 1",
		},
		{
			index: 1,
			kind: "delete",
			tables: ["audit_log"],
			sql: "delete from audit_log\nwhere at < now() - interval '30 days'",
		},
	],
	token: "wrt_0123456789abcdef0123456789abcdef",
	expiresAt: 1_789_000_000_000,
};

const WRITE_SQL = "update customers set tier = 'gold' where id = 1";

describe("the confirm sheet's statement list", () => {
	// The sheet is a portal, so it's checked in the browser; the list is what the reader confirms, so it's checked verbatim here.
	it("renders each statement's kind, targets and text verbatim", () => {
		const markup = renderToStaticMarkup(
			<WritePreviewList statements={PREVIEW.statements} />,
		).replaceAll("&#x27;", "'");

		expect(markup).toContain("update");
		expect(markup).toContain("delete");
		expect(markup).toContain("customers");
		expect(markup).toContain("audit_log");
		// The exact text matters: confirming anything else confirms nothing.
		expect(markup).toContain("update customers\nset tier = 'gold'");
		expect(markup).toContain("interval '30 days'");
	});
});

describe("which surface owns a confirmation_required rejection", () => {
	it("takes the preview a preview-carrying rejection offers", () => {
		expect(
			sheetPreview(
				new DatabaseLaneError(
					"confirmation_required",
					"confirm these statements",
					409,
					PREVIEW,
				),
			),
		).toBe(PREVIEW);
	});

	// With no preview the panel's fallback copy is the surface, so the sheet must not open.
	it("leaves a preview-less confirmation to the panel", () => {
		expect(
			sheetPreview(
				new DatabaseLaneError(
					"confirmation_required",
					"confirm these statements",
					409,
				),
			),
		).toBe(null);
	});

	it("leaves every other rejection to the panel", () => {
		expect(
			sheetPreview(new DatabaseLaneError("schema_drift", "moved", 409)),
		).toBe(null);
		expect(
			sheetPreview(new ConnectorError("unreachable", "nothing there")),
		).toBe(null);
		expect(sheetPreview(null)).toBe(null);
	});
});

/** What the lane sends when the third statement dies: one applied write and one answered read, in document order. */
const PARTIALS: StatementResult[] = [
	{
		index: 0,
		startLine: 1,
		endLine: 1,
		sql: "update customers\nset tier = 'gold'\nwhere id = 1",
		kind: "write",
		write: { kind: "update", tables: ["customers"], applied: 1 },
		columns: [],
		columnTypes: [],
		rows: [],
		rowCount: 0,
		truncated: false,
		tookMs: 9,
	},
	{
		index: 1,
		startLine: 3,
		endLine: 3,
		sql: "select id from customers where tier = 'gold'",
		kind: "rows",
		columns: ["id"],
		columnTypes: [null],
		rows: [[1]],
		rowCount: 1,
		truncated: false,
		tookMs: 2,
	},
];

describe("QueryResults, when a run died mid-document", () => {
	// The cancelled copy points at these results; without the list it points at nothing.
	it("lists the statements that had already answered, verbatim", () => {
		const markup = surface(
			new DatabaseLaneError(
				"cancelled",
				"cancelled before statement 3 of 3",
				499,
				undefined,
				PARTIALS,
			),
		).replaceAll("&#x27;", "'");

		expect(markup).toContain("Run cancelled");
		expect(markup).toContain(
			"write statements that had already applied stay applied",
		);
		// The reader recognises how far it got by the statements they typed.
		expect(markup).toContain("update customers\nset tier = 'gold'");
		expect(markup).toContain("select id from customers where tier = 'gold'");
	});

	// A write shows its parsed kind and targets like the confirm sheet; a read shows only its kind.
	it("badges a write by its kind and targets, a read by its kind alone", () => {
		const markup = surface(
			new DatabaseLaneError("cancelled", "stopped", 499, undefined, PARTIALS),
		);

		expect(markup).toContain('data-kind="update"');
		expect(markup).toContain('data-kind="rows"');
		expect(markup).toContain("customers");
	});

	// A cancel before the first answer, or a refusal that ran nothing, has no statements to show.
	it("keeps the sentence alone when nothing had answered", () => {
		const markup = surface(
			new DatabaseLaneError(
				"cancelled",
				"cancelled before statement 1 of 2",
				499,
			),
		);

		expect(markup).toContain("Run cancelled");
		expect(markup).not.toContain("console-confirm__sql");
	});
});

describe("QueryResults, when the confirm handshake named a code", () => {
	it("says the schema moved, in the sentence that names the fix", () => {
		const markup = surface(
			new DatabaseLaneError("schema_drift", "the hash moved on", 409),
		);

		expect(markup).toContain(
			"The schema changed since the preview — reload the schema, then run it again.",
		);
		// The title fits only one of the code's two cases; the lane's sentence says which.
		expect(markup).toContain("the hash moved on");
		expect(markup).not.toContain(IDLE);
	});

	it("says a spent confirmation is re-earned by the next Run", () => {
		const markup = surface(
			new DatabaseLaneError("confirmation_expired", "the token is gone", 409),
		);

		expect(markup).toContain("press Run again");
		expect(markup).toContain("re-previews");
		expect(markup).not.toContain(IDLE);
	});

	it("names a read-only connector as the reason a write cannot run", () => {
		const markup = surface(
			new DatabaseLaneError("read_only_connector", "writes are off", 403),
		);

		expect(markup).toContain("This connector is read-only");
		expect(markup).not.toContain(IDLE);
	});

	it("falls back to a sentence when the reply carried no preview", () => {
		const markup = surface(
			new DatabaseLaneError(
				"confirmation_required",
				"confirm these statements",
				409,
			),
		);

		expect(markup).toContain(
			"This write needs a confirmation this page cannot show",
		);
		expect(markup).not.toContain(IDLE);
	});
});

describe("the client's confirm round trip", () => {
	/** Answers every `/query` with the same 409 preview; swapping `fetch` keeps the client's status handling real. */
	const laneClient = () => {
		const calls: string[] = [];
		const original = globalThis.fetch;
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			calls.push(String(init?.body));
			return new Response(
				JSON.stringify({
					code: "confirmation_required",
					message: "confirm these statements",
					preview: PREVIEW,
				}),
				{ status: 409, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;
		return {
			client: createDatabaseClient(
				{
					id: "4983:pairing",
					baseUrl: "http://127.0.0.1:4983",
					target: "http://127.0.0.1:4983",
					handshake: () => Promise.reject(new Error("not used")),
				},
				{ token: "t".repeat(43), port: 4983 },
			),
			calls,
			restore: () => {
				globalThis.fetch = original;
			},
		};
	};

	it("hands the rejection's preview to the sheet", async () => {
		const lane = laneClient();
		try {
			await lane.client.runQuery({ sql: WRITE_SQL, runId: "run-ask-0001" });
			expect.unreachable();
		} catch (error) {
			// Parsed off the wire, so compare by value.
			expect(sheetPreview(error as Error)).toEqual(PREVIEW);
		} finally {
			lane.restore();
		}
	});

	// The token rides the same document text byte for byte, which is the binding the lane checks.
	it("puts the token on the confirming resubmission of the same text", async () => {
		const lane = laneClient();
		try {
			await lane.client
				.runQuery({
					sql: WRITE_SQL,
					runId: "run-confirm-01",
					confirmationToken: PREVIEW.token,
				})
				.catch(() => undefined);
		} finally {
			lane.restore();
		}

		expect(JSON.parse(lane.calls.at(-1) ?? "{}")).toMatchObject({
			sql: WRITE_SQL,
			confirmationToken: PREVIEW.token,
		});
	});
});

describe("the client's cancelled round trip", () => {
	// The partial statements must survive both the client and the console's re-wrap.
	it("keeps the statements the death carried on the rejection", async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					code: "cancelled",
					message: "cancelled before statement 3 of 3",
					statements: PARTIALS,
				}),
				{ status: 499, headers: { "content-type": "application/json" } },
			)) as typeof fetch;
		try {
			await createDatabaseClient(
				{
					id: "4983:pairing",
					baseUrl: "http://127.0.0.1:4983",
					target: "http://127.0.0.1:4983",
					handshake: () => Promise.reject(new Error("not used")),
				},
				{ token: "t".repeat(43), port: 4983 },
			).runQuery({ sql: WRITE_SQL, runId: "run-die-0001" });
			expect.unreachable();
		} catch (error) {
			const lane = error as DatabaseLaneError;
			expect(lane).toBeInstanceOf(DatabaseLaneError);
			expect(lane.code).toBe("cancelled");
			// Parsed off the wire, so a new object with the same statements.
			expect(lane.statements).toEqual(PARTIALS);
			const wrapped = consoleRunError(error as Error) as DatabaseLaneError;
			expect(wrapped).toBeInstanceOf(DatabaseLaneError);
			expect(wrapped.statements).toEqual(PARTIALS);
		} finally {
			globalThis.fetch = original;
		}
	});
});

describe("the console's one live region", () => {
	const regions = (markup: string): string[] =>
		Array.from(
			markup.matchAll(/<p[^>]*role="status"[^>]*>([^<]*)<\/p>/g),
			(match) => match[1] ?? "",
		);
	const statement: StatementResult = {
		index: 0,
		startLine: 1,
		endLine: 1,
		sql: "select body from console_notes",
		kind: "rows",
		columns: ["body"],
		columnTypes: [null],
		rows: cells(41),
		rowCount: 41,
		truncated: false,
		tookMs: 3.5,
	};
	const render = (announcement?: string): string[] =>
		regions(
			renderToStaticMarkup(
				<QueryResults
					result={{ statements: [statement], totalMs: 4 }}
					error={null}
					running={false}
					announcement={announcement}
				/>,
			),
		);

	it("says how much came back when the page has nothing to say", () => {
		expect(render()).toEqual(["41 rows."]);
	});

	it("carries the page's notice in the same region, ahead of the result", () => {
		expect(render("Link copied.")).toEqual(["Link copied."]);
	});
});
