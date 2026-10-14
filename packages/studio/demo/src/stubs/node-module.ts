export const createRequire = () => (id: string) => {
	throw new Error(`require("${id}") is unavailable in the browser demo`);
};

export default { createRequire };
