import type { ESTree } from "@oxlint/plugins";

type VisitorKeys = Readonly<Record<string, readonly string[]>>;

/**
 * The decoder method names a boundary uses. A function whose body hands the
 * parameter straight to one of these IS the I/O boundary the message asks for,
 * so its input must stay `unknown`: claiming a domain type would assert the
 * payload is already valid, which is the thing being checked.
 */
const DECODER_METHODS = new Set([
	"parse",
	"parseAsync",
	"safeParse",
	"safeParseAsync",
]);

function isNode(value: unknown): value is ESTree.Node {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string"
	);
}

function decodesName(node: ESTree.Node, name: string): boolean {
	if (node.type !== "CallExpression") return false;
	const callee = node.callee;
	if (
		callee.type !== "MemberExpression" ||
		callee.computed ||
		callee.property.type !== "Identifier" ||
		!DECODER_METHODS.has(callee.property.name)
	) {
		return false;
	}
	const [first] = node.arguments;
	return first?.type === "Identifier" && first.name === name;
}

function searchBody(
	node: ESTree.Node,
	name: string,
	visitorKeys: VisitorKeys,
): boolean {
	if (decodesName(node, name)) return true;

	// SAFETY: Oxlint's visitor keys identify only ESTree child-node properties.
	const fields = node as unknown as Readonly<Record<string, unknown>>;
	for (const key of visitorKeys[node.type] ?? []) {
		const value = fields[key];
		if (isNode(value)) {
			if (searchBody(value, name, visitorKeys)) return true;
			continue;
		}
		if (!Array.isArray(value)) continue;
		for (const child of value) {
			if (isNode(child) && searchBody(child, name, visitorKeys)) return true;
		}
	}
	return false;
}

/** Whether this function body decodes the named parameter at its boundary. */
export function isDecodedInBody(
	body: ESTree.Node | null | undefined,
	name: string,
	visitorKeys: VisitorKeys,
): boolean {
	if (body === null || body === undefined || name.length === 0) return false;
	return searchBody(body, name, visitorKeys);
}
