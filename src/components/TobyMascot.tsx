interface TobyMascotProps {
  size?: number;
  className?: string;
  digging?: boolean;
}

export function TobyMascot({ size = 200, className = '', digging = false }: TobyMascotProps) {
  return (
    <img
      src="/toby-mascot.png"
      width={size}
      height={size}
      className={className}
      alt="Toby, the savings detective dog"
      role="img"
      data-digging={digging ? "true" : "false"}
      style={{ width: size, height: size, objectFit: "contain" }}
    />
  );
}
