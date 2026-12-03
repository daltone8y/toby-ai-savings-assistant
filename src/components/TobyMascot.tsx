interface TobyMascotProps { size?: number; className?: string; digging?: boolean; }
export function TobyMascot({ size = 200, className = '', digging = false }: TobyMascotProps) {
  return (
    <img
      src="/toby-mascot.webp"
      width={size}
      height={size}
      className={className}
      alt="Toby, your AI savings detective"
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
      }}
    />
  );
}
