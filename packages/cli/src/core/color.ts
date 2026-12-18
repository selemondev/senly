import { styleText } from "node:util";

export type Paint = (text: string) => string;

export interface Palette {
	bold: Paint;
	dim: Paint;
	gray: Paint;
	red: Paint;
	green: Paint;
	yellow: Paint;
	cyan: Paint;
	magenta: Paint;
	purple: Paint;
}

type Format = Parameters<typeof styleText>[0];

const style =
	(format: Format): Paint =>
	(text) =>
		styleText(format, text, { validateStream: false });

const plain: Paint = (text) => text;

const colored: Palette = {
	bold: style("bold"),
	dim: style("dim"),
	gray: style("gray"),
	red: style("red"),
	green: style("green"),
	yellow: style("yellow"),
	cyan: style("cyan"),
	magenta: style("magenta"),
	purple: (text) => `\u001B[38;5;141m${text}\u001B[39m`,
};

const uncolored: Palette = {
	bold: plain,
	dim: plain,
	gray: plain,
	red: plain,
	green: plain,
	yellow: plain,
	cyan: plain,
	magenta: plain,
	purple: plain,
};

export const palette = (enabled: boolean): Palette =>
	enabled ? colored : uncolored;
