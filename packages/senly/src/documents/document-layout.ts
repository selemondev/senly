import {
	type Currency,
	DEFAULT_CURRENCY,
	formatMoney,
	money as sharedMoney,
} from "@senly/shared";

import { PAGE_HEIGHT, PAGE_WIDTH, type PdfFont, textWidth } from "./pdf";

export const LEFT = 50;
export const RIGHT = PAGE_WIDTH - 50;
export const TOP = PAGE_HEIGHT - 52;
export const BOTTOM = 70;
export const PAGE_NUMBER_Y = 36;
export const QTY_RIGHT = 370;
export const UNIT_RIGHT = 455;
export const DESCRIPTION_WIDTH = 270;
export const META_LEFT = 340;
export const TOTALS_LEFT = 320;
export const BODY = 9.5;
export const SMALL = 8.5;
export const ROW = 14;

const MILLISECONDS_PER_SECOND = 1000;

const dateFormats = new Map<string, Intl.DateTimeFormat>();

const dateFormatFor = (timeZone: string): Intl.DateTimeFormat => {
	let format = dateFormats.get(timeZone);
	if (!format) {
		format = new Intl.DateTimeFormat("en-KE", {
			day: "numeric",
			month: "short",
			year: "numeric",
			timeZone,
		});
		dateFormats.set(timeZone, format);
	}
	return format;
};

export const money = (
	minorUnits: number,
	currency: Currency = DEFAULT_CURRENCY,
): string => formatMoney(sharedMoney(minorUnits, currency));

export const date = (unixSeconds: number, timeZone: string): string =>
	dateFormatFor(timeZone).format(
		new Date(unixSeconds * MILLISECONDS_PER_SECOND),
	);

export const wrap = (
	text: string,
	width: number,
	size: number,
	font: PdfFont,
) => {
	const rows: string[] = [];
	let row = "";
	for (const word of text.split(/\s+/).filter(Boolean)) {
		const candidate = row ? `${row} ${word}` : word;
		if (textWidth(candidate, size, font) <= width) {
			row = candidate;
			continue;
		}
		if (row) rows.push(row);
		row = word;
		while (textWidth(row, size, font) > width) {
			let cut = row.length - 1;
			while (cut > 1 && textWidth(row.slice(0, cut), size, font) > width) cut--;
			rows.push(row.slice(0, cut));
			row = row.slice(cut);
		}
	}
	if (row) rows.push(row);
	return rows.length ? rows : [""];
};
