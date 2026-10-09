// Bun's bundle of core creates a `require` at import time; nothing on a demo path calls it.
export const createRequire = () => (id: string) => {
	throw new Error(`require("${id}") is unavailable in the browser demo`);
};

export default { createRequire };
