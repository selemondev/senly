/**
 * The console's results surface as the reader sees it. The rules behind the
 * grid are proven in `console-results-view.test.ts`; what is proven here is
 * the one thing a pure test cannot say — that a run which failed puts its
 * reason on this surface rather than leaving the idle sentence up, since the
 * app-wide mutation toast is deliberately off for a run (`meta.surface` in
 * lib/queries.ts) and this panel is the only surface it has.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ConnectorError } from "../src/lib/connector";
import { DatabaseLaneError } from "../src/lib/database-client";
import { QueryResults } from "../src/routes/database/console/results";
import { consoleRunError } from "../src/routes/database/errors";

const IDLE = "Nothing has run yet. Results appear here.";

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
			onCancel={() => undefined}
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
