export type PanelSize = number | string;

export type PanelSizeUnit = "px" | "%";

export interface ParsedPanelSize {
	value: number;
	unit: PanelSizeUnit;
}

export function parsePanelSize(
	size: PanelSize | undefined,
): ParsedPanelSize | undefined {
	if (size === undefined) return undefined;
	if (Object.is(Number(size), size)) return { value: Number(size), unit: "px" };
	const text = String(size).trim();
	return {
		value: Number.parseFloat(text),
		unit: text.endsWith("px") ? "px" : "%",
	};
}

export function toPanelUnit(
	size: ParsedPanelSize | undefined,
	unit: PanelSizeUnit,
	groupSize: number | undefined,
): number | undefined {
	if (!size) return undefined;
	if (size.unit === unit) return size.value;
	if (!groupSize) return undefined;
	return unit === "px"
		? (size.value / 100) * groupSize
		: (size.value / groupSize) * 100;
}
