import type {
	CommandDoc,
	HelpDocument,
	OptionDoc,
} from "../framework/describe";

export const SHELLS = ["bash", "zsh", "fish"] as const;

export type Shell = (typeof SHELLS)[number];

export const isShell = (value: string): value is Shell =>
	SHELLS.some((shell) => shell === value);

const BIN = "senly";

const flags = (option: OptionDoc): string[] => {
	if (option.negated) return [`--no-${option.name}`];
	return [
		`--${option.name}`,
		...(option.negatable ? [`--no-${option.name}`] : []),
		...(option.short === null ? [] : [`-${option.short}`]),
	];
};

const key = (path: string[]): string => `/${path.join("/")}`;

const child = (parent: string, name: string): string =>
	`${parent === "/" ? "" : parent}/${name}`;

interface Tree {
	children: Map<string, string[]>;
	aliases: Map<string, string>;
	options: Map<string, string[]>;
	valued: string[];
	docs: Map<string, CommandDoc>;
}

const treeOf = (document: HelpDocument): Tree => {
	const children = new Map<string, string[]>();
	const aliases = new Map<string, string>();
	const options = new Map<string, string[]>();
	const docs = new Map<string, CommandDoc>();
	const globals = document.globalOptions.flatMap(flags);
	const valued = new Set<string>();
	for (const option of document.globalOptions) {
		if (option.type === "string") valued.add(`--${option.name}`);
	}
	const add = (parent: string, name: string): void => {
		children.set(parent, [...(children.get(parent) ?? []), name]);
	};
	for (const doc of document.commands) {
		const path = key(doc.path);
		const parent = key(doc.path.slice(0, -1));
		const name = doc.path.at(-1) ?? "";
		docs.set(path, doc);
		add(parent, name);
		for (const alias of doc.aliases) {
			add(parent, alias);
			aliases.set(child(parent, alias), name);
		}
		options.set(path, doc.options.flatMap(flags));
		for (const option of doc.options) {
			if (option.type === "string") valued.add(`--${option.name}`);
		}
	}
	options.set("/", globals);
	for (const [path, own] of options) {
		options.set(path, path === "/" ? own : [...own, ...globals]);
	}
	return { children, aliases, options, valued: [...valued].toSorted(), docs };
};

const bashQuote = (text: string): string =>
	`'${text.replaceAll("'", "'\\''")}'`;

const bash = (tree: Tree): string => {
	const lines = [
		`# bash completion for ${BIN}`,
		"declare -A _senly_commands=(",
		...[...tree.children].map(
			([path, names]) => `  [${bashQuote(path)}]=${bashQuote(names.join(" "))}`,
		),
		")",
		"declare -A _senly_aliases=(",
		...[...tree.aliases].map(
			([path, name]) => `  [${bashQuote(path)}]=${bashQuote(name)}`,
		),
		")",
		"declare -A _senly_options=(",
		...[...tree.options].map(
			([path, names]) => `  [${bashQuote(path)}]=${bashQuote(names.join(" "))}`,
		),
		")",
		`_senly_valued=${bashQuote(` ${tree.valued.join(" ")} `)}`,
		"_senly_complete() {",
		'  local cur="${COMP_WORDS[COMP_CWORD]}" node="/" word key i',
		"  for ((i = 1; i < COMP_CWORD; i++)); do",
		'    word="${COMP_WORDS[i]}"',
		'    if [[ "$_senly_valued" == *" $word "* ]]; then ((i++)); continue; fi',
		'    [[ "$word" == -* ]] && continue',
		'    key="${node%/}/$word"',
		'    if [[ -n "${_senly_aliases[$key]+x}" ]]; then word="${_senly_aliases[$key]}"; key="${node%/}/$word"; fi',
		'    if [[ " ${_senly_commands[$node]} " == *" $word "* ]]; then node="$key"; fi',
		"  done",
		'  if [[ "$cur" == -* ]]; then',
		'    COMPREPLY=($(compgen -W "${_senly_options[$node]}" -- "$cur"))',
		"  else",
		'    COMPREPLY=($(compgen -W "${_senly_commands[$node]}" -- "$cur"))',
		"  fi",
		"}",
		`complete -F _senly_complete ${BIN}`,
	];
	return `${lines.join("\n")}\n`;
};

const zsh = (tree: Tree): string => {
	const lines = [
		`#compdef ${BIN}`,
		"_senly() {",
		"  local -A commands aliases options",
		"  commands=(",
		...[...tree.children].map(
			([path, names]) => `    ${bashQuote(path)} ${bashQuote(names.join(" "))}`,
		),
		"  )",
		"  aliases=(",
		...[...tree.aliases].map(
			([path, name]) => `    ${bashQuote(path)} ${bashQuote(name)}`,
		),
		"  )",
		"  options=(",
		...[...tree.options].map(
			([path, names]) => `    ${bashQuote(path)} ${bashQuote(names.join(" "))}`,
		),
		"  )",
		`  local valued=${bashQuote(` ${tree.valued.join(" ")} `)}`,
		'  local node="/" word key i',
		"  for (( i = 2; i < CURRENT; i++ )); do",
		'    word="${words[i]}"',
		'    if [[ "$valued" == *" $word "* ]]; then (( i++ )); continue; fi',
		'    [[ "$word" == -* ]] && continue',
		'    key="${node%/}/$word"',
		'    if [[ -n "${aliases[$key]-}" ]]; then word="${aliases[$key]}"; key="${node%/}/$word"; fi',
		'    if [[ " ${commands[$node]} " == *" $word "* ]]; then node="$key"; fi',
		"  done",
		'  if [[ "${words[CURRENT]}" == -* ]]; then',
		"    compadd -- ${=options[$node]}",
		"  else",
		"    compadd -- ${=commands[$node]}",
		"  fi",
		"}",
		`compdef _senly ${BIN}`,
	];
	return `${lines.join("\n")}\n`;
};

const fishQuote = (text: string): string =>
	`'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

const fish = (document: HelpDocument, tree: Tree): string => {
	const lines = [`# fish completion for ${BIN}`, `complete -c ${BIN} -f`];
	const seen = (path: string[]): string =>
		path.map((word) => `__fish_seen_subcommand_from ${word}`).join("; and ");
	const optionLine = (option: OptionDoc, condition: string | null): string => {
		const parts = [`complete -c ${BIN}`];
		if (condition !== null) parts.push(`-n ${fishQuote(condition)}`);
		if (option.negated) parts.push(`-l no-${option.name}`);
		else {
			parts.push(`-l ${option.name}`);
			if (option.short !== null) parts.push(`-s ${option.short}`);
		}
		if (option.type === "string") parts.push("-r");
		parts.push(`-d ${fishQuote(option.summary)}`);
		return parts.join(" ");
	};
	for (const option of document.globalOptions)
		lines.push(optionLine(option, null));
	for (const doc of document.commands) {
		const parent = doc.path.slice(0, -1);
		const name = doc.path.at(-1) ?? "";
		const condition =
			parent.length === 0
				? "__fish_use_subcommand"
				: `${seen(parent)}; and not __fish_seen_subcommand_from ${(tree.children.get(key(parent)) ?? []).join(" ")}`;
		for (const word of [name, ...doc.aliases]) {
			lines.push(
				`complete -c ${BIN} -n ${fishQuote(condition)} -a ${word} -d ${fishQuote(doc.summary)}`,
			);
		}
	}
	for (const doc of document.commands) {
		const own = tree.children.get(key(doc.path)) ?? [];
		const condition =
			own.length === 0
				? seen(doc.path)
				: `${seen(doc.path)}; and not __fish_seen_subcommand_from ${own.join(" ")}`;
		for (const option of doc.options) lines.push(optionLine(option, condition));
	}
	return `${lines.join("\n")}\n`;
};

export const renderCompletion = (
	shell: Shell,
	document: HelpDocument,
): string => {
	const tree = treeOf(document);
	switch (shell) {
		case "bash":
			return bash(tree);
		case "zsh":
			return zsh(tree);
		case "fish":
			return fish(document, tree);
	}
};
