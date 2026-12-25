import { CreditCard, Gauge, ReceiptText, Webhook } from "lucide-react";

import type { usageExamples } from "./usage-examples";

type Kind = (typeof usageExamples)[number]["art"];
const white = "var(--senly-color-card)";
const ink = "var(--senly-color-foreground)";
const accent = "var(--accent)";
const shade = "var(--shade)";
const pearl = "var(--senly-color-raised)";

function gradient(id: string, colors: string[], vertical = false) {
	return (
		<linearGradient
			id={id}
			x1="0"
			y1="0"
			x2={vertical ? "0.18" : "1"}
			y2={vertical ? "1" : "0.32"}
		>
			{colors.map((color, index) => {
				const offset = index / (colors.length - 1);
				return <stop key={offset} offset={offset} stopColor={color} />;
			})}
		</linearGradient>
	);
}

function object(kind: Kind) {
	const paint = (name: string) => `url(#industry-${kind}-${name})`;
	const finish = paint("finish");
	const metal = paint("metal");
	const enamel = paint("enamel");
	const edge = paint("edge");
	const glass = paint("glass");

	switch (kind) {
		case "chip":
			return (
				<g transform="translate(180 134)">
					<g className="chip-face" transform="scale(1 .77) rotate(-32)">
						{[18, 9, 0].map((y) => (
							<g key={y} transform={`translate(${-y * 0.53} ${y * 0.85})`}>
								<rect
									x="-88"
									y="-88"
									width="176"
									height="176"
									rx="16"
									fill={y === 9 ? accent : metal}
									stroke={ink}
									strokeOpacity=".14"
								/>
							</g>
						))}
						<rect
							x="-88"
							y="-88"
							width="176"
							height="176"
							rx="16"
							fill={enamel}
							stroke={white}
							strokeWidth="2"
						/>
						{[0, 90, 180, 270].map((r) => (
							<g key={r} transform={`rotate(${r})`}>
								<path
									className="chip-pins"
									d="M-66 -78H66"
									stroke={edge}
									strokeWidth="11"
									strokeDasharray="3.5 3"
								/>
								<path
									d="M-55 -68H55"
									stroke={accent}
									strokeWidth="3"
									strokeDasharray="1 4"
								/>
								<circle cx="-73" cy="-73" r="3" fill={edge} />
							</g>
						))}
						<rect
							x="-62"
							y="-62"
							width="124"
							height="124"
							rx="10"
							fill={metal}
						/>
						<rect
							x="-59"
							y="-59"
							width="118"
							height="118"
							rx="9"
							fill={finish}
							stroke={white}
							strokeOpacity=".7"
						/>
						<path
							d="M-58 5 Q0 -22 58 -12 V-50 Q58 -59 49 -59 H-49 Q-58 -59 -58 -50Z"
							fill={glass}
						/>
						<g fill={white} className="chip-mark">
							<path d="M-15 -19H31L15 -9H-31Z" />
							<path d="M-15 -5H31L15 5H-31Z" />
							<path d="M-15 9H31L15 19H-31Z" />
						</g>
					</g>
				</g>
			);
		case "solar":
			return (
				<g>
					<path
						d="M121 225L179 210L240 225L181 242Z"
						fill={metal}
						stroke={pearl}
					/>
					<path d="M121 225L181 240L240 225V231L181 247L121 231Z" fill={edge} />
					<rect x="167" y="140" width="27" height="88" rx="5" fill={edge} />
					<g transform="translate(180 114)">
						<g className="panel-face" transform="matrix(.94 .205 -.37 .95 0 0)">
							<g transform="translate(-103.5 -79.5)">
								<rect y="7" width="207" height="159" rx="6" fill={edge} />
								<rect
									width="207"
									height="159"
									rx="6"
									fill={enamel}
									stroke={metal}
									strokeWidth="3"
								/>
								<rect
									x="6"
									y="6"
									width="195"
									height="147"
									rx="2"
									fill={finish}
								/>
								<rect
									x="6"
									y="6"
									width="195"
									height="147"
									fill={paint("cells")}
								/>
								<path d="M6 6H201V41C104 43 70 110 6 120Z" fill={glass} />
								<clipPath id="industry-solar-cut">
									<rect x="6" y="6" width="195" height="147" rx="2" />
								</clipPath>
								<g clipPath={paint("cut")}>
									<path
										className="panel-reflection"
										d="M-34 0H-4L-70 160H-100ZM-53 0H-45L-111 160H-119Z"
										fill={white}
										opacity=".5"
									/>
								</g>
							</g>
						</g>
					</g>
				</g>
			);
		case "sensor":
			return (
				<g transform="translate(177 132)">
					<g className="square-face" transform="rotate(-12)">
						<ellipse
							cx="9"
							cy="9"
							rx="95"
							ry="99"
							fill={metal}
							stroke={pearl}
						/>
						<ellipse rx="95" ry="99" fill={edge} stroke={white} />
						<ellipse rx="91" ry="95" fill={enamel} />
						<ellipse
							rx="83"
							ry="87"
							fill={finish}
							stroke={pearl}
							strokeWidth="2"
						/>
						<ellipse
							rx="76"
							ry="79"
							fill="none"
							stroke={white}
							strokeWidth="5"
							strokeDasharray="1 5"
							opacity=".85"
						/>
						<path
							className="thermostat-arc"
							d="M-61 32A69 69 0 1 1 61 32"
							pathLength="100"
							strokeDasharray="71 100"
							fill="none"
							stroke={white}
							strokeWidth="3"
							strokeLinecap="round"
						/>
						<circle
							className="thermostat-knob"
							cx="53"
							cy="-45"
							r="5"
							fill={white}
						/>
						<g textAnchor="middle" fill={white} fontSize="55" fontWeight="500">
							<text x="2" y="16" className="thermostat-idle">
								22°
							</text>
							<text x="2" y="16" className="thermostat-active" opacity="0">
								24°
							</text>
						</g>
						<path d="M-79 20Q-32 -10 78 -26A83 87 0 0 0 -79 20Z" fill={glass} />
						<path
							d="M-11 40Q0 30 11 40M-6 46Q0 40 6 46M0 51h.1"
							stroke={white}
							strokeWidth="3"
							strokeLinecap="round"
							fill="none"
						/>
					</g>
				</g>
			);
		case "storage":
			return (
				<g transform="translate(180 153.25)">
					{[46, 0, -46].map((y) => (
						<g key={y} transform={`translate(0 ${y})`}>
							<g className="server-tray" data-level={y}>
								<g className="server-front" transform="matrix(1 .34 0 1 0 0)">
									<path
										d="M-108 0H0V36H-99Q-108 36 -108 27Z"
										fill={metal}
										stroke={pearl}
									/>
									<path
										d="M-88 19H-67M-59 19H-56"
										stroke={accent}
										strokeWidth="5"
										strokeLinecap="round"
									/>
								</g>
								<g className="server-front" transform="matrix(1 -.34 0 1 0 0)">
									<path
										d="M0 0H108V27Q108 36 99 36H0Z"
										fill={edge}
										stroke={pearl}
									/>
									<path
										d="M20 18H92"
										strokeWidth="16"
										stroke={ink}
										strokeOpacity=".45"
										strokeDasharray="1.5 3"
									/>
								</g>
								<path
									className="server-lid"
									d="M-108 -36.72L-10 -71Q0 -74 10 -71L108 -36.72L10 -1Q0 2 -10 -1Z"
									fill={y === -46 ? finish : enamel}
									stroke={white}
								/>
							</g>
						</g>
					))}
				</g>
			);
		case "robot":
			return (
				<g strokeLinejoin="round">
					<path d="M61 214L74 186H160L174 214V228H61Z" fill={metal} />
					<path d="M62 219H173" stroke={shade} strokeWidth="6" />
					<path
						d="M95 188L65 78L118 69L139 188Z"
						fill={finish}
						stroke={accent}
					/>
					<path
						d="M91 81L192 46L250 117"
						stroke={edge}
						fill="none"
						strokeWidth="40"
						strokeLinecap="round"
					/>
					<path
						d="M92 77L192 42L252 114"
						stroke={finish}
						fill="none"
						strokeWidth="30"
						strokeLinecap="round"
					/>
					<g stroke={edge} strokeWidth="12" fill="none">
						<path d="M252 110V149M235 145H269" />
						<path className="jaw-left" d="M240 146L223 166V187" />
						<path className="jaw-right" d="M264 146L281 166V187" />
					</g>
					{[
						[114, 173, 32],
						[90, 80, 29],
						[190, 45, 24],
						[251, 120, 20],
					].map(([x, y, r]) => (
						<g key={x} transform={`translate(${x} ${y})`}>
							<circle r={r} fill={metal} />
							<circle r={r} transform="scale(.78)" fill={enamel} />
							<circle r="9" fill={finish} />
						</g>
					))}
				</g>
			);
		case "charger":
			return (
				<g transform="translate(0 1)">
					<path
						d="M224 80C326 87 276 232 256 223S292 134 239 128"
						stroke={ink}
						strokeWidth="9"
						fill="none"
					/>
					<rect x="111" y="22" width="132" height="220" rx="28" fill={metal} />
					<rect
						x="102"
						y="20"
						width="126"
						height="222"
						rx="26"
						fill={enamel}
						stroke={pearl}
					/>
					<rect x="111" y="29" width="108" height="160" rx="19" fill={finish} />
					<path d="M179 57L137 119H161L152 158L194 96H169Z" fill={white} />
					<rect
						x="131"
						y="168"
						width="68"
						height="7"
						rx="3.5"
						fill={white}
						opacity=".3"
					/>
					<rect
						className="charge-level"
						x="131"
						y="168"
						width="68"
						height="7"
						rx="3.5"
						fill={white}
					/>
					<path
						d="M144 210H189"
						stroke={accent}
						strokeWidth="5"
						strokeLinecap="round"
					/>
					<path d="M240 146V111H263V146Z" fill={metal} />
				</g>
			);
		case "sim":
		case "agent":
			return (
				<g transform="translate(178 132)">
					<g className="square-face" transform="rotate(-12)">
						{kind === "sim" ? (
							<path
								d="M-70 -94Q-70 -103 -60 -103H25L70 -58V93Q70 103 60 103H-60Q-70 103 -70 93Z"
								fill={finish}
								stroke={white}
								strokeWidth="2"
							/>
						) : (
							<rect
								x="-75"
								y="-108"
								width="150"
								height="216"
								rx="14"
								fill={finish}
								stroke={white}
								strokeWidth="2"
							/>
						)}
						<g
							transform={
								kind === "sim"
									? "translate(0 6)"
									: "translate(23 -52) scale(.52)"
							}
						>
							<rect
								x="-42"
								y="-46"
								width="84"
								height="92"
								rx="13"
								fill={metal}
								stroke={white}
							/>
							<path
								d="M-13 -46V-21L-20 -14V14L-13 21V46M13 -46V-21L20 -14V14L13 21V46M-42 -21H-13M-42 0H-20M-42 21H-13M42 -21H13M42 0H20M42 21H13"
								stroke={ink}
								strokeOpacity=".5"
								fill="none"
							/>
						</g>
						<path
							d="M-68 83Q-46 74 68 38L68 91Q68 100 59 100H-59Q-68 100 -68 91Z"
							fill={glass}
						/>
						{kind === "sim" ? (
							<g
								className="signal-bars"
								stroke={white}
								strokeWidth="6"
								strokeLinecap="round"
							>
								<path d="M-45 -62V-66" />
								<path d="M-33 -62V-72" />
								<path d="M-21 -62V-78" />
								<path d="M-9 -62V-84" />
							</g>
						) : (
							<g
								className="radio-waves"
								fill="none"
								stroke={white}
								strokeWidth="3"
								strokeLinecap="round"
							>
								<path d="M-30 -59Q-26 -52 -30 -45" />
								<path d="M-23 -64Q-16 -52 -23 -40" />
								<path d="M-16 -69Q-6 -52 -16 -35" />
							</g>
						)}
						{kind === "agent" && (
							<path
								fill={white}
								d="M23 65H54L43 72H12ZM23 75H54L43 82H12ZM23 85H54L43 92H12Z"
							/>
						)}
					</g>
				</g>
			);
		case "api":
			return (
				<g transform="translate(180 135)">
					{[
						{
							side: "top",
							projection: "matrix(.88 .27 -.46 .33 0 -77)",
							surface: enamel,
						},
						{
							side: "right",
							projection: "matrix(.46 -.33 0 1 67.76 20.79)",
							surface: metal,
						},
						{
							side: "front",
							projection: "matrix(.88 .27 0 1 -35.42 25.41)",
							surface: finish,
						},
					].map(({ side, projection, surface }) => (
						<g
							key={side}
							className="package-face"
							data-side={side}
							transform={projection}
						>
							{[
								{ x: -39, y: -39, Icon: Gauge },
								{ x: 39, y: -39, Icon: ReceiptText },
								{ x: -39, y: 39, Icon: CreditCard },
								{ x: 39, y: 39, Icon: Webhook },
							].map(({ x, y, Icon }) => (
								<g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
									<g className="sdk-module">
										<rect
											x="-38"
											y="-38"
											width="76"
											height="76"
											rx="7"
											fill={surface}
											stroke={white}
											strokeWidth="1.5"
										/>
										<path
											d="M-36 8Q-6 -2 36 -16V-30Q36 -36 30 -36H-30Q-36 -36 -36 -30Z"
											fill={glass}
										/>
										{side === "front" && (
											<Icon
												className="module-symbol"
												opacity="0"
												x="-20"
												y="-20"
												size={40}
												strokeWidth="1.75"
												color={white}
											/>
										)}
									</g>
								</g>
							))}
							{side === "front" && (
								<path
									className="package-mark"
									d="M-31 -21L-52 0L-31 21M31 -21L52 0L31 21M10 -35L-10 35"
									stroke={white}
									strokeWidth="10"
									strokeLinecap="round"
									strokeLinejoin="round"
								/>
							)}
						</g>
					))}
				</g>
			);
	}
}

export function IndustryArt({ kind }: { kind: Kind }) {
	const id = `industry-${kind}`;
	return (
		<div aria-hidden="true" className="industry-art">
			<svg aria-hidden="true" viewBox="0 0 360 270" fill="none">
				<defs>
					{gradient(`${id}-metal`, [
						pearl,
						white,
						"var(--senly-color-border-strong)",
						pearl,
						white,
						"var(--senly-color-border-strong)",
						white,
					])}
					{gradient(`${id}-edge`, [
						white,
						"var(--senly-color-border-strong)",
						white,
						pearl,
					])}
					{gradient(`${id}-enamel`, [white, pearl, white], true)}
					{gradient(
						`${id}-finish`,
						["var(--tint)", accent, shade, "var(--flare)", "var(--tint)"],
						true,
					)}
					<linearGradient id={`${id}-glass`} x1="0" x2=".4" y1="0" y2="1">
						<stop stopColor={white} stopOpacity=".65" />
						<stop offset=".85" stopColor={white} stopOpacity="0" />
						<stop offset="1" stopColor={white} stopOpacity=".25" />
					</linearGradient>
					{kind === "solar" && (
						<pattern
							id={`${id}-cells`}
							width="39"
							height="49"
							x="6"
							y="6"
							patternUnits="userSpaceOnUse"
						>
							<path
								d="M5 0H34L39 5V44L34 49H5L0 44V5Z"
								stroke={white}
								strokeWidth="1.5"
							/>
							<path
								d="M9 0V49M19 0V49M29 0V49"
								stroke={white}
								opacity=".5"
								strokeWidth=".8"
							/>
							<path
								d="M0 5H39M0 10H39M0 15H39M0 20H39M0 25H39M0 30H39M0 35H39M0 40H39M0 45H39"
								stroke={white}
								opacity=".4"
								strokeWidth=".6"
							/>
						</pattern>
					)}
				</defs>
				<g id={id}>{object(kind)}</g>
			</svg>
		</div>
	);
}
