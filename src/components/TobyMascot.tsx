interface TobyMascotProps { size?: number; className?: string; digging?: boolean; }
export function TobyMascot({ size = 200, className = '', digging = false }: TobyMascotProps) {
  return (
    <img
      src="https://github.com/user-attachments/assets/27f7313f-77ff-48d1-8252-d6d7853e3983?v=toby-20261203"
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
