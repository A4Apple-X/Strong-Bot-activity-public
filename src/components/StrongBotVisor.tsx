interface StrongBotVisorProps {
  tone?: 'crimson' | 'amber' | 'emerald';
  pulsing?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

const TONE_MAP = {
  crimson: {
    primary: '#EF4444',
    glow: 'rgba(239, 68, 68, 0.45)',
    core: '#FCA5A5',
    border: '#3A1D21',
  },
  amber: {
    primary: '#F59E0B',
    glow: 'rgba(245, 158, 11, 0.45)',
    core: '#FDE68A',
    border: '#3B2D14',
  },
  emerald: {
    primary: '#10B981',
    glow: 'rgba(16, 185, 129, 0.42)',
    core: '#A7F3D0',
    border: '#12382D',
  },
} as const;

const SIZE_CLASS = {
  sm: 'h-9 w-12',
  md: 'h-16 w-24',
  lg: 'h-24 w-36',
} as const;

export function StrongBotVisor({
  tone = 'crimson',
  pulsing = false,
  size = 'md',
}: StrongBotVisorProps) {
  const c = TONE_MAP[tone];

  return (
    <div
      className={`relative flex items-center justify-center ${SIZE_CLASS[size]} ${
        pulsing ? 'animate-visor-pulse' : ''
      }`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 180 100"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-full w-full"
        style={{
          filter: pulsing ? undefined : `drop-shadow(0 0 12px ${c.glow})`,
        }}
      >
        {/* Outer brutalist chamfered chassis */}
        <polygon
          points="20,6 160,6 176,32 176,68 160,94 20,94 4,68 4,32"
          fill="#101318"
          stroke={c.primary}
          strokeWidth="2.5"
        />
        {/* Inner armor bevel */}
        <polygon
          points="28,16 152,16 164,36 164,64 152,84 28,84 16,64 16,36"
          fill="#0B0D10"
          stroke={c.border}
          strokeWidth="1.5"
        />
        {/* Corner reticle ticks */}
        <path d="M36 28 H52 M128 28 H144 M36 72 H52 M128 72 H144" stroke="#363E4D" strokeWidth="1.5" />
        {/* Optical visor recess */}
        <polygon points="28,40 152,40 144,60 36,60" fill="#181216" stroke={c.border} strokeWidth="1" />
        {/* Primary glowing optical slit */}
        <rect x="38" y="45" width="104" height="10" fill={c.primary} opacity="0.92" />
        <rect x="52" y="48.5" width="76" height="3" fill={c.core} opacity="0.9" />
        {/* Active scanning beam */}
        {pulsing ? (
          <g className="animate-visor-scan">
            <rect x="74" y="42" width="32" height="16" fill="#FFFFFF" opacity="0.32" />
            <rect x="86" y="40" width="8" height="20" fill="#FFFFFF" opacity="0.88" />
          </g>
        ) : (
          <rect x="84" y="43" width="12" height="14" fill={c.core} opacity="0.7" />
        )}
        {/* Chin vents */}
        <path d="M62 72 H74 M82 72 H98 M106 72 H118" stroke={c.primary} strokeWidth="2" opacity="0.65" />
      </svg>
    </div>
  );
}
