import { CodeWindowView } from "./code-window-view";
import { langFromName, type CodeLang } from "./highlight";
import { highlightCodeNode } from "./highlight-twoslash";

export interface CodeWindowProps {
	files: { name: string; code: string; lang?: CodeLang }[];
	defaultFile?: string;
	label: string;
	highlightLines?: number[];
}

export async function CodeWindow({
	files,
	defaultFile,
	label,
	highlightLines,
}: CodeWindowProps) {
	const initial = defaultFile ?? files[0]?.name;
	const rendered = await Promise.all(
		files.map(async (file) => ({
			name: file.name,
			node: await highlightCodeNode(
				file.code,
				file.lang ?? langFromName(file.name),
				file.name === initial ? highlightLines : undefined,
			),
		})),
	);
	return (
		<CodeWindowView files={rendered} defaultFile={initial} label={label} />
	);
}
