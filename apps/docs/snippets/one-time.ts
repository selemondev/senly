import { shared } from "@senly/core";

import { billing } from "./billing";
import { pool } from "./db";

// Acme Field Guide, KES 2,500 paid once
const COURSE_PRICE = "price_field_guide";

// Buyer clicks "Buy course"
export async function buyCourse(customerId: string) {
	const checkout = await billing.checkout.sessions.create({
		mode: "PAYMENT",
		customer_id: customerId,
		line_items: [{ price_id: COURSE_PRICE, quantity: 1 }],
		success_url: "/library",
		cancel_url: "/course",
	});
	return checkout.url;
}

// Back on /library: unlock the course once checkout is complete
export async function unlockCourse(customerId: string) {
	const { data } = await billing.checkout.sessions.list({
		customer_id: customerId,
		status: shared.CheckoutSessionStatus.COMPLETE,
		limit: 100,
	});
	const paid = data.some((session) =>
		session.line_items.some((item) => item.price_id === COURSE_PRICE),
	);
	if (!paid) return false;
	await pool.query(
		"insert into enrollments values ($1, $2) on conflict do nothing",
		[customerId, COURSE_PRICE],
	);
	return true;
}

// Run once: hear about paid checkouts even if the buyer closes the tab
export const watchPaidCheckouts = () =>
	billing.webhooks.create({
		url: "https://acme.example/hooks/senly",
		enabled_events: [shared.EventsEnum.CHECKOUT_SESSION_COMPLETED],
		api_version: "2026-08-27",
	});
