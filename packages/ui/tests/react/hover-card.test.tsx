import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "../../src/hover-card";

describe("HoverCard", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<HoverCard>
				<HoverCardTrigger className="consumer-class" href="/ada">
					@ada
				</HoverCardTrigger>
				<HoverCardContent>Ada Lovelace</HoverCardContent>
			</HoverCard>,
		);

		expect(markup).toContain('data-slot="hover-card-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("@ada");
	});
});
