interface TobyMascotProps { size?: number; className?: string; digging?: boolean; variant?: 'search' | 'welcome'; }
export function TobyMascot({ size = 200, className = '', digging = false, variant = 'search' }: TobyMascotProps) {
  return (
    <img
      src={variant === "welcome" ? "/toby-welcome-20261208.webp" : "/toby-mascot-20261208.webp"}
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
      }}
    />
  );
}
