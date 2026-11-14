import { describe, expect, test } from "vitest";

import { applyEmailBrand } from "@/core/emails/brand";

const content = {
	subject: "Invoice INV-0001",
	html: "<p>Amount due</p>",
	text: "Amount due",
};

describe("applyEmailBrand", () => {
	test("returns the content unchanged when no brand is set", () => {
		expect(applyEmailBrand(content, undefined)).toBe(content);
	});

	test("adds the name to the HTML header and the text body", () => {
		const branded = applyEmailBrand(content, { name: "Acme Ltd" });
		expect(branded.subject).toBe(content.subject);
		expect(branded.html).toContain("Acme Ltd");
		expect(branded.html).not.toContain("<img");
		expect(branded.html.endsWith(content.html)).toBe(true);
		expect(branded.text).toBe("Acme Ltd\n\nAmount due");
	});

	test("adds the logo as an image when both name and logo are set", () => {
		const branded = applyEmailBrand(content, {
			name: "Acme Ltd",
			logoUrl: "https://acme.test/logo.png",
		});
		expect(branded.html).toContain(
			'<img src="https://acme.test/logo.png" alt="Acme Ltd"',
		);
		expect(branded.html).toContain("Acme Ltd");
	});

	test("escapes markup in the name", () => {
		const branded = applyEmailBrand(content, { name: "<b>Acme</b> & Co" });
		expect(branded.html).toContain("&lt;b&gt;Acme&lt;/b&gt; &amp; Co");
		expect(branded.html).not.toContain("<b>Acme");
	});
});
