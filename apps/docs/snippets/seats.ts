import { billing } from "./billing";

// seats is the team size after the change
type Team = { itemId: string; seats: number };

// Admin starts the Team plan (KES 500 per seat) for current members.
// Invoiced plans start active, so seats can be given straight away.
export async function startTeam(customerId: string, members: string[]) {
	const subscription = await billing.subscriptions.create({
		customer_id: customerId,
		items: [{ price_id: "price_team_seat", quantity: members.length }],
		collection_method: "SEND_INVOICE",
		days_until_due: 14,
	});
	const item = subscription.items[0];
	if (!item) throw new Error("Team plan has no seat item");
	for (const userId of members) await giveSeat(item.id, userId);
	return item.id;
}

// Someone joins: the next invoice bills one more seat, and they get it now
export async function addMember(team: Team, userId: string) {
	await setSeats(team);
	return giveSeat(team.itemId, userId);
}

// Someone leaves: free their seat, and the next invoice bills one fewer
export async function removeMember(team: Team, seatId: string) {
	await billing.subscriptionItems.seats.revoke({ id: team.itemId, seatId });
	await setSeats(team);
}

function setSeats({ itemId, seats }: Team) {
	return billing.subscriptionItems.update({ id: itemId, quantity: seats });
}

function giveSeat(itemId: string, userId: string) {
	return billing.subscriptionItems.seats.assign({
		id: itemId,
		external_seat_id: userId,
	});
}
