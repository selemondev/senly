import types from "@demo/pg-types";

export class Pool {
	constructor() {
		throw new Error("pg is unavailable in the browser demo");
	}
}

export class Client {
	constructor() {
		throw new Error("pg is unavailable in the browser demo");
	}
}

export { types };

export default { types, Pool, Client };
