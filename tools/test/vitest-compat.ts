import { setDefaultTimeout } from "bun:test";

process.env.VITEST ??= "true";
setDefaultTimeout(10_000);
