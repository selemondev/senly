import { flutterwave } from "@senlys/provider/flutterwave";

export const providers = [flutterwave({ channel: ["card", "mpesa"] })];
