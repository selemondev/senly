export const createPool = (): never => {
	throw new Error("mysql2 is unavailable in the browser demo");
};

export const createConnection = createPool;

export default { createPool, createConnection };
