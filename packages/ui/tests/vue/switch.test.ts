import { flushPromises } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Switch } from "../../src/vue/switch";
import { renderVue } from "./forms-dom";

describe("Switch", () => {
	it("toggles exactly once from a wrapping label and a for label", async () => {
		const host = await renderVue(() =>
			h("div", [
				h("label", { "data-testid": "wrap" }, [h(Switch), "Alerts"]),
				h("label", { for: "digest", "data-testid": "for" }, "Digest"),
				h(Switch, { id: "digest" }),
			]),
		);
		const [alerts, digest] = Array.from(
			host.querySelectorAll('[data-slot="switch"]'),
		);
		const click = async (target: Element | null | undefined) => {
			target?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			await flushPromises();
		};
		await click(host.querySelector('[data-testid="wrap"]'));
		expect(alerts?.getAttribute("aria-checked")).toBe("true");
		await click(alerts);
		expect(alerts?.getAttribute("aria-checked")).toBe("false");
		await click(host.querySelector('[data-testid="for"]'));
		expect(digest?.getAttribute("aria-checked")).toBe("true");
	});
});
