import type { CodeLine, HomeData } from "./home.data";
import { PLUGIN_ORDER, type PluginId } from "./plugins";

export function buildPlaygroundLines(
	pg: HomeData["playground"],
	enabled: ReadonlySet<PluginId>,
): CodeLine[] {
	const active = PLUGIN_ORDER.filter((id) => enabled.has(id));
	const lines: CodeLine[] = [pg.coreImport];

	if (active.length > 0) {
		const { prefix, nameColor, separator, suffix } = pg.pluginImport;
		const names = active.flatMap((id, i) => [
			...(i > 0 ? [separator] : []),
			{ content: id, color: nameColor },
		]);
		lines.push([...prefix, ...names, ...suffix]);
	}

	lines.push(...pg.beforePlugins);

	if (active.length > 0) {
		lines.push(
			pg.pluginsOpen,
			...active.map((id) => pg.pluginCalls[id]),
			pg.pluginsClose,
		);
	} else {
		lines.push(pg.pluginsEmpty);
	}

	lines.push(...pg.tail);
	return lines;
}

/** Indexes of lines in `next` whose text does not appear in `prev`. */
export function addedLineIndexes(prev: CodeLine[], next: CodeLine[]): number[] {
	const join = (line: CodeLine) => line.map((token) => token.content).join("");
	const before = new Set(prev.map(join));
	return next.flatMap((line, i) => (before.has(join(line)) ? [] : [i]));
}
