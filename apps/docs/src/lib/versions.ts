export interface DocsVersion {
	label: string;
	href: string;
}

export const DOCS_VERSIONS: readonly DocsVersion[] = [
	{ label: "v1", href: "/docs/introduction" },
];

export const CURRENT_DOCS_VERSION = "v1";
