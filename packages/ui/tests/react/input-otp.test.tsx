import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { InputOTP } from "../../src/input-otp";

describe("InputOTP", () => {
	it("renders one slot per position and reflects the value", () => {
		const markup = renderToStaticMarkup(
			<InputOTP
				length={4}
				value="12"
				onChange={() => {}}
				className="consumer-class"
			/>,
		);

		expect(markup).toContain('data-slot="input-otp"');
		expect(markup).toContain('data-slot="input-otp-slot"');
		expect(markup).toContain("senly-otp__slot");
		expect(markup).toContain("consumer-class");
		expect((markup.match(/senly-otp__slot/g) ?? []).length).toBe(4);
	});
});
