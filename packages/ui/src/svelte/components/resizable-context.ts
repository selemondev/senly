import { getContext, setContext } from "svelte";

type Orientation = "horizontal" | "vertical";

export type PanelSize = number | string;

interface ResizableGroup {
	orientation: () => Orientation;
	size: () => number;
}

const KEY = Symbol("senly-resizable");

export function setResizableGroup(group: ResizableGroup): void {
	setContext(KEY, group);
}

export function useResizableGroup(): ResizableGroup {
	return (
		getContext<ResizableGroup | undefined>(KEY) ?? {
			orientation: () => "horizontal",
			size: () => 0,
		}
	);
}

export function toPercent(
	value: PanelSize | undefined,
	groupSize: number,
): number | undefined {
	if (value === undefined) return undefined;
	const pixels =
		value === +value
			? +value
			: String(value).trim().endsWith("px")
				? Number.parseFloat(String(value))
				: undefined;
	if (pixels === undefined) return Number.parseFloat(String(value));
	return groupSize > 0 ? (pixels / groupSize) * 100 : undefined;
}
