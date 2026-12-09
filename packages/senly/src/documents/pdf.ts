export type PdfFont = "regular" | "bold";

export type PdfOperation =
	| {
			kind: "text";
			x: number;
			y: number;
			size: number;
			font: PdfFont;
			text: string;
	  }
	| { kind: "line"; x1: number; y1: number; x2: number; y2: number };

export type PdfDocument = {
	title: string;
	pages: readonly (readonly PdfOperation[])[];
};

export const PAGE_WIDTH = 595.28;
export const PAGE_HEIGHT = 841.89;

const FIRST_ASCII = 32;

const ASCII_WIDTHS: Record<PdfFont, readonly number[]> = {
	regular: [
		278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
		278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
		584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556,
		833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
		278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222,
		500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
		500, 334, 260, 334, 584,
	],
	bold: [
		278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278,
		278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584,
		584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611,
		833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333,
		278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278,
		556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556,
		500, 389, 280, 389, 584,
	],
};

type PdfGlyph = {
	code: number;
	width: number;
};

const WIN_ANSI_EXTRAS = new Map<string, PdfGlyph>([
	["\u2022", { code: 0x95, width: 350 }],
	["\u2013", { code: 0x96, width: 556 }],
	["\u2014", { code: 0x97, width: 1000 }],
	["\u2018", { code: 0x91, width: 222 }],
	["\u2019", { code: 0x92, width: 222 }],
	["\u201C", { code: 0x93, width: 333 }],
	["\u201D", { code: 0x94, width: 333 }],
]);

const LATIN1_WIDTH = 556;
const UNKNOWN = "?";

const glyph = (char: string, font: PdfFont): PdfGlyph => {
	const code = char.codePointAt(0) ?? 0;
	if (code >= FIRST_ASCII && code <= 126) {
		return { code, width: ASCII_WIDTHS[font][code - FIRST_ASCII] ?? 0 };
	}
	if (code >= 0xa0 && code <= 0xff) return { code, width: LATIN1_WIDTH };
	const extra = WIN_ANSI_EXTRAS.get(char);
	if (extra) return extra;
	if (/\s/.test(char)) return glyph(" ", font);
	return glyph(UNKNOWN, font);
};

export const textWidth = (
	text: string,
	size: number,
	font: PdfFont,
): number => {
	let units = 0;
	for (const char of text) units += glyph(char, font).width;
	return (units * size) / 1000;
};

const encodeString = (text: string, font: PdfFont): string => {
	let out = "";
	for (const char of text) {
		const { code } = glyph(char, font);
		const encoded = String.fromCharCode(code);
		out +=
			encoded === "(" || encoded === ")" || encoded === "\\"
				? `\\${encoded}`
				: encoded;
	}
	return `(${out})`;
};

const num = (value: number): string => String(Math.round(value * 100) / 100);

const FONT_RESOURCE: Record<PdfFont, string> = { regular: "F1", bold: "F2" };

const contentStream = (operations: readonly PdfOperation[]): string =>
	operations
		.map((operation) =>
			operation.kind === "text"
				? `BT /${FONT_RESOURCE[operation.font]} ${num(operation.size)} Tf 1 0 0 1 ${num(operation.x)} ${num(operation.y)} Tm ${encodeString(operation.text, operation.font)} Tj ET`
				: `0.75 G 0.5 w ${num(operation.x1)} ${num(operation.y1)} m ${num(operation.x2)} ${num(operation.y2)} l S 0 G`,
		)
		.join("\n");

export const buildPdf = (document: PdfDocument): Uint8Array<ArrayBuffer> => {
	const objects: string[] = [];
	const add = (body: string): number => objects.push(body);

	const catalog = add("");
	const pages = add("");
	const regular = add(
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
	);
	const bold = add(
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
	);
	const info = add(
		`<< /Title ${encodeString(document.title, "regular")} /Producer (Senly) >>`,
	);
	const pageIds = document.pages.map((operations) => {
		const stream = contentStream(operations);
		const content = add(
			`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
		);
		return add(
			`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`,
		);
	});
	objects[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
	objects[pages - 1] =
		`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

	let pdf = "%PDF-1.4\n";
	const offsets = objects.map((body, index) => {
		const offset = pdf.length;
		pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
		return offset;
	});
	const xref = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) {
		pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Uint8Array.from(pdf, (char) => char.charCodeAt(0));
};
