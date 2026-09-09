import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Toaster, toast } from "../src/toast";

describe("Toast", () => {
	it("exposes an imperative toast() helper", () => {
		expect(typeof toast).toBe("function");
	});

	it("renders the Toaster without throwing", () => {
		expect(() => renderToStaticMarkup(<Toaster />)).not.toThrow();
	});
});
