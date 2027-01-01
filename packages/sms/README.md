# @senlys/sms

SMS notifications are text messages about a customer’s account. When a customer pays an invoice, for example, the receipt can include the invoice number and the amount they paid.

For automatic receipts, connect an SMS provider to your Senly billing instance. If your application already handles payments and decides when to send a receipt, use the [standalone SMS client](https://senly.dev/docs/sms/standalone).

## Install the Package

In a billing project running Node.js 24 or later, install the version of `@senlys/sms` that matches `@senlys/core`.

```bash
npm install @senlys/sms
```

```bash
pnpm add @senlys/sms
```

```bash
yarn add @senlys/sms
```

```bash
bun add @senlys/sms
```

## Check the Route

An SMS provider is the service that delivers your texts. A route matches each recipient’s phone number to a provider.

In this example, `countries` assigns Kenyan numbers (`KE`) to Africa’s Talking and Nigerian numbers (`NG`) to Termii. Customers who receive a text through Termii see `Acme` as the sender.

Use `previewSmsRoute` to check a number locally, without entering account credentials or sending a text.

```ts
import { previewSmsRoute } from "@senlys/sms";
import { africasTalking } from "@senlys/sms/africas-talking";
import { termii } from "@senlys/sms/termii";

const providers = [
	africasTalking({ countries: ["KE"] }),
	termii({ countries: ["NG"], from: "Acme" }),
];

const route = previewSmsRoute(providers, { to: "+254712345678" });
console.log(route);
```

For `+254712345678`, the preview returns `country: "KE"` and `provider: "africas-talking"`. Only one entry lists `KE`, so there are no alternative providers (`fallbacks: []`).

## Connect a Sender

An adapter connects your billing application to your provider account. Choose a guide below to set up the account and create the adapter.

| Provider                                                       | How to check a receipt                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [Africa’s Talking](https://senly.dev/docs/sms/africas-talking) | Read a test receipt in the simulator or check a live delivery report in your account. |
| [Mobile Sasa](https://senly.dev/docs/sms/mobilesasa)           | Receive signed delivery reports or look up a message by ID.                           |
| [Termii](https://senly.dev/docs/sms/termii)                    | Look up a delivery report by message ID.                                              |
| [Twilio](https://senly.dev/docs/sms/twilio)                    | Receive delivery updates on your server or look up a message by ID.                   |
