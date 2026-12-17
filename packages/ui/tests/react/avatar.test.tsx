import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Avatar, AvatarFallback } from "../../src/avatar";

describe("Avatar", () => {
	it("renders the root and fallback slots", () => {
		const markup = renderToStaticMarkup(
			<Avatar className="consumer-class">
				<AvatarFallback>SB</AvatarFallback>
			</Avatar>,
		);

		expect(markup).toContain('data-slot="avatar"');
		expect(markup).toContain('data-slot="avatar-fallback"');
		expect(markup).toContain("senly-avatar");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("SB");
	});
});
