import type { ThemeRegistration } from "shiki";

const token = (name: string) => `var(--senly-code-${name})`;

export const SENLY_CODE_THEME: ThemeRegistration = {
	name: "senly-code",
	type: "light",
	colors: {
		"editor.foreground": token("foreground"),
		"editor.background": token("background"),
	},
	tokenColors: [
		{
			settings: { foreground: token("foreground") },
		},
		{
			scope: ["comment", "punctuation.definition.comment"],
			settings: { foreground: token("comment") },
		},
		{
			scope: [
				"keyword",
				"storage",
				"storage.type",
				"storage.modifier",
				"keyword.operator.new",
				"keyword.operator.expression",
				"keyword.control",
				"variable.language.this",
			],
			settings: { foreground: token("keyword") },
		},
		{
			scope: [
				"keyword.operator",
				"punctuation",
				"meta.brace",
				"punctuation.separator",
				"punctuation.terminator",
				"punctuation.accessor",
			],
			settings: { foreground: token("punctuation") },
		},
		{
			scope: [
				"string",
				"string.template",
				"punctuation.definition.string",
				"markup.inline",
				"markup.fenced_code",
			],
			settings: { foreground: token("string") },
		},
		{
			scope: [
				"constant.numeric",
				"constant.language",
				"constant.character",
				"constant.other",
				"support.constant",
				"variable.other.enummember",
			],
			settings: { foreground: token("constant") },
		},
		{
			scope: [
				"entity.name.function",
				"support.function",
				"meta.function-call entity.name.function",
				"entity.name.command",
			],
			settings: { foreground: token("function") },
		},
		{
			scope: [
				"entity.name.type",
				"entity.name.class",
				"support.type",
				"support.class",
				"entity.other.inherited-class",
				"entity.name.tag",
			],
			settings: { foreground: token("type") },
		},
		{
			scope: [
				"variable.parameter",
				"meta.object-literal.key",
				"support.type.property-name",
				"entity.other.attribute-name",
				"variable.other.property",
				"variable.other.object.property",
			],
			settings: { foreground: token("property") },
		},
		{
			scope: ["string.unquoted.argument.shell", "string.unquoted.shell"],
			settings: { foreground: token("string") },
		},
		{
			scope: [
				"variable.other.normal.shell",
				"variable.other.assignment.shell",
				"punctuation.definition.variable.shell",
			],
			settings: { foreground: token("keyword") },
		},
		{
			scope: ["constant.other.option", "constant.other.option.dash.shell"],
			settings: { foreground: token("constant") },
		},
		{
			scope: [
				"support.type.property-name.json",
				"punctuation.support.type.property-name.json",
			],
			settings: { foreground: token("property") },
		},
		{
			scope: ["markup.inserted"],
			settings: { foreground: token("string") },
		},
		{
			scope: ["markup.deleted"],
			settings: { foreground: token("keyword") },
		},
	],
};
