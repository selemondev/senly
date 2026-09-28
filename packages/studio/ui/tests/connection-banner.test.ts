import { describe, expect, it } from "vitest";

import { connectionBanner } from "../src/shell/connection-banner";

const app = "Acme";

describe("connectionBanner", () => {
	it("shows nothing for a writable development connector", () => {
		expect(
			connectionBanner({
				environment: "development",
				readOnly: false,
				appName: app,
			}),
		).toBeNull();
	});

	it("says why actions are off on a read-only development connector", () => {
		expect(
			connectionBanner({
				environment: "development",
				readOnly: true,
				appName: app,
			}),
		).toMatch(/read-only/i);
	});

	it("keeps the environment warning and adds read-only beside it", () => {
		const writable = connectionBanner({
			environment: "production",
			readOnly: false,
			appName: app,
		});
		const readOnly = connectionBanner({
			environment: "production",
			readOnly: true,
			appName: app,
		});
		expect(writable).not.toMatch(/read-only/i);
		expect(readOnly).toContain(writable);
		expect(readOnly).toMatch(/read-only/i);
	});
});
