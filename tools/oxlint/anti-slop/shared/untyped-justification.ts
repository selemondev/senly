import type { ESTree, SourceCode } from "@oxlint/plugins";

/** Some values truly have no domain type (deep-clone primitives, views of foreign APIs), so a marker comment states why. */
export const DEFAULT_UNTYPED_MARKERS = ["STRUCTURAL"] as const;

const commentOwnerKinds = new Set([
	"ExpressionStatement",
	"PropertyDefinition",
	"ReturnStatement",
	"ThrowStatement",
	"TSInterfaceDeclaration",
	"TSTypeAliasDeclaration",
	"VariableDeclaration",
]);

/** Read the configured marker words, falling back to `STRUCTURAL`. */
export function configuredUntypedMarkers(option: unknown): readonly string[] {
	if (typeof option !== "object" || option === null || !("markers" in option)) {
		return DEFAULT_UNTYPED_MARKERS;
	}
	const configured = option.markers;
	if (!Array.isArray(configured)) return DEFAULT_UNTYPED_MARKERS;
	const markers = configured.flatMap((marker) =>
		typeof marker === "string" && marker.trim().length > 0
			? [marker.trim()]
			: [],
	);
	return markers.length > 0 ? markers : DEFAULT_UNTYPED_MARKERS;
}

/** Build the `MARKER: prose` pattern, requiring prose after the colon. */
export function untypedMarkerPattern(markers: readonly string[]): RegExp {
	const alternation = markers
		.map((marker) => marker.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`))
		.join("|");
	return new RegExp(
		String.raw`(?:^|[^\p{L}\p{N}_])(?:${alternation})\s*:\s*\S`,
		"u",
	);
}

/** The marker may sit on the node, on its declaring statement, or on that statement's `export`. */
export function hasUntypedJustification(
	sourceCode: SourceCode,
	node: ESTree.Node,
	pattern: RegExp,
): boolean {
	let current: ESTree.Node = node;
	while (true) {
		const justified = sourceCode
			.getCommentsBefore(current)
			.some((comment) => pattern.test(comment.value));
		if (justified) return true;

		if (commentOwnerKinds.has(current.type)) {
			const owner: ESTree.Node | null = current.parent;
			if (
				owner === null ||
				(owner.type !== "ExportNamedDeclaration" &&
					owner.type !== "ExportDefaultDeclaration")
			) {
				return false;
			}
			return sourceCode
				.getCommentsBefore(owner)
				.some((comment) => pattern.test(comment.value));
		}

		const parent: ESTree.Node | null = current.parent;
		if (parent === null || parent.type === "Program") return false;
		current = parent;
	}
}
