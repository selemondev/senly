import { billing } from "./billing";

const endpoint = await billing.webhooks.create({
	url: "https://hooks.example.com/senly",
	enabled_events: ["invoice.paid"],
	api_version: "2026-11-26",
});

console.log("Registered webhook", endpoint.id);
