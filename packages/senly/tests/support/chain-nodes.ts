const CHAIN_NODES_REQUIRED_ENV = "SENLY_REQUIRE_CHAIN_NODES";

export const chainNodesRequired = (): boolean =>
	process.env[CHAIN_NODES_REQUIRED_ENV] === "1";

export const chainNodeUnavailable = (reason: string): string => {
	if (chainNodesRequired()) {
		throw new Error(
			`${reason}, and ${CHAIN_NODES_REQUIRED_ENV}=1 turns a skip into a failure`,
		);
	}
	return reason;
};
