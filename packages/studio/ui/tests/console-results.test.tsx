import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

/**
 * The console's results surface as the reader sees it. The rules behind the
 * grid are proven in `console-results-view.test.ts`; what is proven here is
 * what a whole panel says — that a run which failed puts its reason on this
 * surface rather than leaving the idle sentence up, since the app-wide
 * mutation toast is deliberately off for a run (`meta.surface` in
 * lib/queries.ts) and this panel is the only surface it has, and that a
 * statement the lane stopped is reported by the limit that stopped it, since
 * the counter, the badge and the notice are three places one wrong cause can
 * send the reader to the wrong edit.
 */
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

/**
 * One statement, rendered by the panel the console page puts under the
 * editor. React escapes the apostrophe in a sentence like `the run's budget`;
 * the reader is shown the apostrophe, so it is read back as one and these
 * assertions can quote the copy as written.
 */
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
							patch.columnTypes ??
							(patch.columns ?? ["body"]).map(() => null),
					},
				],
				totalMs: 4,
			}}
			error={null}
			running={false}
		/>,
	).replaceAll("&#x27;", "'");

/**
 * The whole path a rejected run takes: what the mutation rejected with, as
 * the page maps it (`consoleRunError`), rendered by the panel that the page
 * puts under the editor.
 */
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

	// `post` parses the body of a 2xx after the status checks, so a connector
	// answering 200 with a non-JSON body rejects with the parser's own error.
	it("still shows an error the client did not classify", () => {
		const markup = surface(new SyntaxError("Unexpected end of JSON input"));

		expect(markup).toContain("Something went wrong");
		expect(markup).toContain("Unexpected end of JSON input");
		expect(markup).not.toContain(IDLE);
	});

	// The console reads `invalid_query` as being about the statement the
	// reader typed, which only happens if the lane's error is still retyped
	// on its way to the panel (errors.tsx `CONSOLE_COPY`).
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

	// The 8 MiB ledger stops a `bytea` page a long way inside the 500-row
	// cap, and the edit that answers it is the one edit the row-cap copy does
	// not name.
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

	// Text-format EXPLAIN arrives as a rows statement of postgres's own
	// `QUERY PLAN` column and has no row cap of its own, so the only thing
	// that can stop one is the budget — and what it lost are plan lines.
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

	// `truncatedBy` is optional on the wire: a connector from another release
	// can report the bit without the cause. Guessing one would send the
	// reader to an edit that may not help, so the panel states the fact both
	// causes share and prescribes nothing.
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
	// The budget is a per-run ledger: nine blob statements spend it and the
	// tenth comes back with nothing at all. An empty grid under that notice
	// may not read as "your query matched nothing".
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

/** One write document the connector would ask to confirm, as the lane parses it. */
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
	// The portal means the sheet itself is driven in the browser, not in
	// static markup; the list is what the reader confirms against, so it is
	// what has to be verbatim here.
	it("renders each statement's kind, targets and text verbatim", () => {
		const markup = renderToStaticMarkup(
			<WritePreviewList statements={PREVIEW.statements} />,
		).replaceAll("&#x27;", "'");

		expect(markup).toContain("update");
		expect(markup).toContain("delete");
		expect(markup).toContain("customers");
		expect(markup).toContain("audit_log");
		// The exact text, newline and apostrophe included: a confirmation of
		// anything else would be a confirmation of nothing.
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

	// No preview, no sheet: the panel's fallback copy is the surface, and
	// the sheet must not open over a reply it cannot show.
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

/**
 * What a three-statement document had already answered when its third
 * statement died mid-run: one applied write, one answered read, document
 * order kept — exactly what the lane sends on the error body.
 */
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
	// The cancelled copy promises "the results and the connector's journal
	// say how far it got"; this list is the results it means, on the only
	// surface a run has. Without it the sentence points at nothing.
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
		// The exact text, newline and apostrophe included: the reader
		// recognises how far it got by the statements they typed.
		expect(markup).toContain("update customers\nset tier = 'gold'");
		expect(markup).toContain("select id from customers where tier = 'gold'");
	});

	// A write wears the kind the classifier parsed and the tables it
	// targeted — the same badge-and-targets head the confirm sheet shows
	// before a write runs — while a read wears the kind its own results
	// carry and names no table.
	it("badges a write by its kind and targets, a read by its kind alone", () => {
		const markup = surface(
			new DatabaseLaneError("cancelled", "stopped", 499, undefined, PARTIALS),
		);

		expect(markup).toContain('data-kind="update"');
		expect(markup).toContain('data-kind="rows"');
		expect(markup).toContain("customers");
	});

	// A cancel that landed before the first statement answered carries no
	// statements, and so does every refusal that executed nothing: the
	// copy's promise is about results, and there are none to show.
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
		// The title fits only one of the code's two cases; the lane's own
		// sentence is what says which — a cold lane never previewed a
		// schema for anything to have moved.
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
	/**
	 * A connector that answers every `/query` with the same 409 preview.
	 * `fetch` is swapped, not stubbed at the network layer, so the client's
	 * own status handling runs exactly as it does in the app.
	 */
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
			// The client parses the reply, so the preview on the rejection
			// is a new object: same statements, token and expiry.
			expect(sheetPreview(error as Error)).toEqual(PREVIEW);
		} finally {
			lane.restore();
		}
	});

	// The confirm button's resubmission in one wire shape: the token rides
	// the same document, byte for byte — the binding the lane checks.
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
	// The lane sends the partial statements on the error body for every
	// mid-document death; the client and the console's re-wrap must both
	// keep them for the panel to show.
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
