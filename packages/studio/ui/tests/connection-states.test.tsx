import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConnectorError } from "../src/lib/connector";
import { ConnectorErrorState } from "../src/shell/connection-states";

const screen = (error: Error): string =>
	renderToStaticMarkup(
		<ConnectorErrorState
			error={error}
			baseUrl="http://127.0.0.1:4983"
			onRetry={() => Promise.resolve()}
			onUnpair={() => {}}
		/>,
	).replaceAll("&#x27;", "'");

describe("connector error screen", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("tells the reader to update Studio when the connector speaks another protocol", () => {
		vi.stubGlobal("window", { localStorage: { getItem: () => null } });
		const markup = screen(
			new ConnectorError(
				"protocol",
				"The connector's /api/studio/handshake response did not match protocol 1.0.",
			),
		);

		expect(markup).toContain("Studio cannot read the connector's response");
		expect(markup).toContain("@senly/studio@latest");
	});

	it("shows the unexplained failure without install advice for a code error", () => {
		const markup = screen(new TypeError("pairing.port is undefined"));

		expect(markup).toContain("Studio couldn't finish the request");
		expect(markup).toContain(
			"Check the connector's terminal output, then try again.",
		);
		expect(markup).toContain("pairing.port is undefined");
		expect(markup).not.toContain("@senly/studio@latest");
		expect(markup).not.toContain("different versions");
	});
});
