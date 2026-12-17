import { CodeWindowView } from "./code-window-view";
import { highlightCode, langFromName, type CodeLang } from "./highlight";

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
			html: await highlightCode(
				file.code,
				file.lang ?? langFromName(file.name),
				file.name === initial ? highlightLines : undefined,
			),
		})),
	);
	// Reserve the tallest file without mounting every highlighted token twice.
	const rows = Math.max(1, ...files.map(({ code }) => code.split("\n").length));
	return (
		<CodeWindowView
			rows={rows}
			files={rendered}
			defaultFile={initial}
			label={label}
		/>
	);
}
