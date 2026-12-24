interface TobyMascotProps { size?: number; className?: string; digging?: boolean; }
export function TobyMascot({ size = 200, className = '', digging = false }: TobyMascotProps) {
  return (
    <img
      src="/toby-mascot.webp?v=20261218-brand1"
      width={size}
      height={size}
      className={className}
      alt="Toby, the savings detective dog"
      role="img"
      data-digging={digging ? "true" : "false"}
      loading="eager"
      decoding="async"
      style={{
        display: "block",
        width: size,
        height: size,
        minWidth: size,
        minHeight: size,
        maxWidth: "none",
        objectFit: "contain",
        objectPosition: "center",
        opacity: 1,
        visibility: "visible",
        flexShrink: 0,
        mixBlendMode: "screen",
      }}
    />
  );
}
