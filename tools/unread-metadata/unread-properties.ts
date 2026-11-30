import {
	type MethodSignatureDeclaration,
	type Node,
	type PropertyName,
	type PropertySignatureDeclaration,
	type SourceFile,
	type TypeNode,
	isArrayTypeNode,
	isBinaryExpression,
	isBindingElement,
	isDeleteExpression,
	isElementAccessExpression,
	isIdentifier,
	isInterfaceDeclaration,
	isIntersectionTypeNode,
	isMethodSignatureDeclaration,
	isNoSubstitutionTemplateLiteral,
	isObjectBindingPattern,
	isParenthesizedTypeNode,
	isPropertyAccessExpression,
	isPropertySignatureDeclaration,
	isStringLiteral,
	isTypeAliasDeclaration,
	isTypeLiteralNode,
	isTypeOperatorNode,
	isTypeReferenceNode,
	isUnionTypeNode,
	SyntaxKind,
} from "typescript/unstable/ast";
import {
	API,
	type Checker,
	type NodeHandle,
	type Symbol as CompilerSymbol,
} from "typescript/unstable/sync";

export interface AllowedProperty {
	property: string;
	reason: string;
}

export interface UnreadProperty {
	property: string;
	file: string;
	line: number;
}

export interface UnreadPropertiesReport {
	unread: UnreadProperty[];
	unmatchedAllowances: AllowedProperty[];
}

type Member = PropertySignatureDeclaration | MethodSignatureDeclaration;

interface Target extends UnreadProperty {
	name: string;
	declaration: Member;
	read: boolean;
}

interface MemberLookup {
	owner: Node;
	name: string;
}

const propertyNameText = (name: PropertyName): string | undefined =>
	isIdentifier(name) ||
	isStringLiteral(name) ||
	isNoSubstitutionTemplateLiteral(name)
		? name.text
		: undefined;

const collectMembers = (
	members: readonly Node[],
	prefix: string,
	add: (member: Member, name: string, property: string) => void,
): void => {
	for (const member of members) {
		if (
			!isPropertySignatureDeclaration(member) &&
			!isMethodSignatureDeclaration(member)
		) {
			continue;
		}
		const name = propertyNameText(member.name);
		if (name === undefined) continue;
		const property = `${prefix}.${name}`;
		add(member, name, property);
		if (isPropertySignatureDeclaration(member) && member.type) {
			collectTypeMembers(member.type, property, add);
		}
	}
};

const collectTypeMembers = (
	node: TypeNode,
	prefix: string,
	add: (member: Member, name: string, property: string) => void,
): void => {
	if (isTypeLiteralNode(node)) collectMembers(node.members, prefix, add);
	else if (isUnionTypeNode(node) || isIntersectionTypeNode(node)) {
		for (const type of node.types) collectTypeMembers(type, prefix, add);
	} else if (isArrayTypeNode(node)) {
		collectTypeMembers(node.elementType, prefix, add);
	} else if (isParenthesizedTypeNode(node) || isTypeOperatorNode(node)) {
		collectTypeMembers(node.type, prefix, add);
	} else if (isTypeReferenceNode(node)) {
		for (const type of node.typeArguments ?? []) {
			collectTypeMembers(type, prefix, add);
		}
	}
};

const isWriteOnly = (access: Node): boolean =>
	isDeleteExpression(access.parent) ||
	(isBinaryExpression(access.parent) &&
		access.parent.left === access &&
		access.parent.operatorToken.kind === SyntaxKind.EqualsToken);

const handleKey = (handle: NodeHandle): string =>
	`${handle.path}#${handle.index}`;

const covers = (allowance: AllowedProperty, property: string): boolean =>
	property === allowance.property ||
	property.startsWith(`${allowance.property}.`);

export const findUnreadProperties = (options: {
	root: string;
	tsconfig: string;
	types: Readonly<Record<string, readonly string[]>>;
	allowed: readonly AllowedProperty[];
}): UnreadPropertiesReport => {
	const api = new API({ cwd: options.root });
	try {
		const project = api
			.updateSnapshot({ openProjects: [options.tsconfig] })
			.getProject(options.tsconfig);
		if (!project) throw new Error(`${options.tsconfig} did not load`);
		const { program, checker } = project;

		const targets: Target[] = [];
		for (const [file, typeNames] of Object.entries(options.types)) {
			const sourceFile = program.getSourceFile(`${options.root}/${file}`);
			if (!sourceFile) {
				throw new Error(`${file} is not in ${options.tsconfig}`);
			}
			const add = (declaration: Member, name: string, property: string) =>
				targets.push({
					property,
					name,
					file,
					line:
						sourceFile.getLineAndCharacterOfPosition(
							declaration.name.getStart(sourceFile),
						).line + 1,
					declaration,
					read: false,
				});
			for (const type of typeNames) {
				const declaration = sourceFile.statements.find(
					(statement) =>
						(isTypeAliasDeclaration(statement) ||
							isInterfaceDeclaration(statement)) &&
						statement.name.text === type,
				);
				if (declaration && isInterfaceDeclaration(declaration)) {
					collectMembers(declaration.members, type, add);
				} else if (declaration && isTypeAliasDeclaration(declaration)) {
					collectTypeMembers(declaration.type, type, add);
				} else {
					throw new Error(`${file} declares no type ${type}`);
				}
			}
		}

		const checked = targets.filter(
			(target) =>
				!options.allowed.some((allowance) =>
					covers(allowance, target.property),
				),
		);
		const targetsByDeclaration = new Map<string, Target>();
		const pending = new Map<string, number>();
		const declarationSymbols = checker.getSymbolAtLocation(
			checked.map((target) => target.declaration.name),
		);
		checked.forEach((target, index) => {
			const handle = declarationSymbols[index]?.declarations.find(
				(declaration) => declaration.resolve() === target.declaration,
			);
			if (!handle) {
				throw new Error(`${target.property} has no symbol`);
			}
			targetsByDeclaration.set(handleKey(handle), target);
			pending.set(target.name, (pending.get(target.name) ?? 0) + 1);
		});

		const markRead = (symbol: CompilerSymbol | undefined): void => {
			for (const handle of symbol?.declarations ?? []) {
				const target = targetsByDeclaration.get(handleKey(handle));
				if (!target || target.read) continue;
				target.read = true;
				const left = pending.get(target.name)! - 1;
				if (left === 0) pending.delete(target.name);
				else pending.set(target.name, left);
			}
		};

		for (const fileName of program.getSourceFileNames()) {
			if (pending.size === 0) break;
			if (fileName.includes("/node_modules/") || fileName.endsWith(".d.ts")) {
				continue;
			}
			const sourceFile = program.getSourceFile(fileName);
			if (!sourceFile) continue;
			const { symbolNodes, lookups } = collectReads(sourceFile, pending);
			if (symbolNodes.length > 0) {
				for (const symbol of checker.getSymbolAtLocation(symbolNodes)) {
					markRead(symbol);
				}
			}
			resolveLookups(checker, lookups, pending, markRead);
		}

		return {
			unread: checked.flatMap(({ property, file, line, read }) =>
				read ? [] : [{ property, file, line }],
			),
			unmatchedAllowances: options.allowed.filter(
				(allowance) =>
					!targets.some((target) => covers(allowance, target.property)),
			),
		};
	} finally {
		api.close();
	}
};

const collectReads = (
	sourceFile: SourceFile,
	pending: ReadonlyMap<string, number>,
) => {
	const symbolNodes: Node[] = [];
	const lookups: MemberLookup[] = [];
	const visit = (node: Node): void => {
		if (isPropertyAccessExpression(node)) {
			if (pending.has(node.name.text) && !isWriteOnly(node)) {
				symbolNodes.push(node.name);
			}
		} else if (isElementAccessExpression(node)) {
			const key = node.argumentExpression;
			if (
				(isStringLiteral(key) || isNoSubstitutionTemplateLiteral(key)) &&
				pending.has(key.text) &&
				!isWriteOnly(node)
			) {
				symbolNodes.push(key);
			}
		} else if (isBindingElement(node) && isObjectBindingPattern(node.parent)) {
			const name = node.propertyName
				? propertyNameText(node.propertyName)
				: node.name && isIdentifier(node.name)
					? node.name.text
					: undefined;
			if (name !== undefined && pending.has(name)) {
				lookups.push({ owner: node.parent, name });
			}
		} else if (
			isBinaryExpression(node) &&
			node.operatorToken.kind === SyntaxKind.InKeyword &&
			(isStringLiteral(node.left) ||
				isNoSubstitutionTemplateLiteral(node.left)) &&
			pending.has(node.left.text)
		) {
			lookups.push({ owner: node.right, name: node.left.text });
		}
		node.forEachChild(visit);
	};
	visit(sourceFile);
	return { symbolNodes, lookups };
};

const resolveLookups = (
	checker: Checker,
	lookups: readonly MemberLookup[],
	pending: ReadonlyMap<string, number>,
	markRead: (symbol: CompilerSymbol | undefined) => void,
): void => {
	if (lookups.length === 0) return;
	const ownerTypes = checker.getTypeAtLocation(
		lookups.map((lookup) => lookup.owner),
	);
	lookups.forEach((lookup, index) => {
		const ownerType = ownerTypes[index];
		if (!ownerType || !pending.has(lookup.name)) return;
		const types = ownerType.isUnionType() ? ownerType.getTypes() : [ownerType];
		for (const type of types) {
			markRead(checker.getPropertyOfType(type, lookup.name));
		}
	});
};
