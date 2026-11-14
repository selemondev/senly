import type {
	CommandDoc,
	HelpDocument,
	OptionDoc,
} from "../framework/describe";

export const SKILL_START = "<!-- commands:start -->";
export const SKILL_END = "<!-- commands:end -->";

const HIDDEN_OPTIONS = new Set(["runtime"]);

const optionText = (option: OptionDoc): string => {
	const short = option.short === null ? "" : `-${option.short}, `;
	const flag = option.negated ? `--no-${option.name}` : `--${option.name}`;
	return `${short}${flag}${option.hint === null ? "" : ` ${option.hint}`}`;
};

const line = (doc: CommandDoc): string => {
	const usage = doc.usage.replace(/ \[options\]$/, "");
	const options = doc.options
		.filter((option) => !HIDDEN_OPTIONS.has(option.name))
		.map((option) => `\`${optionText(option)}\``);
	const tail = options.length === 0 ? "" : ` Options: ${options.join(", ")}.`;
	const examples = doc.examples.filter(
		(example) => example !== `npx @senly/cli ${usage}`,
	);
	const shown =
		examples.length === 0
			? ""
			: `\n  Examples: ${examples.map((example) => `\`${example}\``).join(", ")}.`;
	return `- \`npx @senly/cli ${usage}\`: ${doc.summary}.${tail}${shown}`;
};

export const renderSkillCommands = (document: HelpDocument): string =>
	document.commands
		.filter((doc) => doc.commands.length === 0)
		.map(line)
		.join("\n");

export const applySkillCommands = (skill: string, block: string): string => {
	const start = skill.indexOf(SKILL_START);
	const end = skill.indexOf(SKILL_END);
	if (start === -1 || end === -1 || end < start) {
		throw new Error(
			`The skill file needs ${SKILL_START} and ${SKILL_END} around the command list.`,
		);
	}
	return `${skill.slice(0, start + SKILL_START.length)}\n\n${block}\n\n${skill.slice(end)}`;
};
