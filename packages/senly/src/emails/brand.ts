import type { EmailBrand } from "@senly/email";

export interface EmailContent {
	subject: string;
	html: string;
	text: string;
}

export const escapeHtml = (value: string): string =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");

const renderBrandHeader = (brand: EmailBrand): string => {
	const name = escapeHtml(brand.name.trim());
	const logo = brand.logoUrl?.trim();
	const image = logo
		? `<img src="${escapeHtml(logo)}" alt="${name}" height="40" style="display:block;border:0;height:40px;width:auto;margin:0 0 8px;" />`
		: "";
	return `<div style="font-family:sans-serif;color:#111827;padding:0 0 16px;margin:0 0 24px;border-bottom:1px solid #e5e7eb;">${image}<p style="margin:0;font-size:18px;font-weight:700;">${name}</p></div>`;
};

const FULL_HTML_DOCUMENT_PATTERN =
	/^[\s\uFEFF]*(?:<!doctype\s+html\b|<html\b)/i;

export const isFullHtmlDocument = (html: string): boolean =>
	FULL_HTML_DOCUMENT_PATTERN.test(html);

export const applyEmailBrand = (
	content: EmailContent,
	brand: EmailBrand | undefined,
): EmailContent => {
	const name = brand?.name.trim();
	if (!brand || !name) return content;
	if (isFullHtmlDocument(content.html)) {
		return content;
	}
	return {
		subject: content.subject,
		html: `${renderBrandHeader(brand)}${content.html}`,
		text: `${name}\n\n${content.text}`,
	};
};
