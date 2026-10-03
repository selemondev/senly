export function OgImage({
	title,
	description,
}: {
	title: string;
	description?: string;
}) {
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				justifyContent: "space-between",
				width: "100%",
				height: "100%",
				padding: 72,
				backgroundColor: "#131316",
				color: "#f6f6f7",
				borderBottom: "12px solid #ff5800",
			}}
		>
			<div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
				<div
					style={{
						fontSize: 68,
						fontWeight: 700,
						lineHeight: 1.1,
						letterSpacing: -1.5,
					}}
				>
					{title}
				</div>
				{description ? (
					<div style={{ fontSize: 32, color: "#a3a3ad" }}>{description}</div>
				) : null}
			</div>
			<div style={{ fontSize: 36, fontWeight: 700, color: "#ff5800" }}>
				Senly
			</div>
		</div>
	);
}
