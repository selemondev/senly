import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DetailError } from "../src/components/detail-page";
import { DomainLaneError } from "../src/lib/domain-client";

const render = (element: ReactElement): string => {
	const router = createRouter({
		routeTree: createRootRoute(),
		history: createMemoryHistory(),
	});
	return renderToStaticMarkup(
		<RouterContextProvider router={router}>{element}</RouterContextProvider>,
	);
};

describe("detail error", () => {
	it("shows a malformed id as a missing record with no retry", () => {
		const markup = render(
			<DetailError
				back={null}
				section="Test clocks"
				notFound="unknown_test_clock"
				error={
					new DomainLaneError(
						"invalid_input",
						"id: Expected a Senly ID like clock_<uuid>",
						400,
					)
				}
				onRetry={() => undefined}
			/>,
		);
		expect(markup).toContain("No such test clock");
		expect(markup).not.toContain("The change was not saved");
		expect(markup).not.toContain("Try again");
	});
});
