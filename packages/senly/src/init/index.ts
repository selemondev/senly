import { init } from "../context/init";
import type { SenlyOptions } from "../types/init";
import type { Payment } from "../types/payment";
import { initSenly } from "./base";

export { createPaymentEndpoint as createSenlyEndpoint } from "../api";
export * from "../plugins";
export const createSenly = <Options extends SenlyOptions>(
	options: Pick<SenlyOptions, "emailWriters" | "smsWriters"> & Options,
): Payment<Options> => {
	return initSenly(options, init);
};
