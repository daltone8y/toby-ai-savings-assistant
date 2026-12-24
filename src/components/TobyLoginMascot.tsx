interface TobyLoginMascotProps { size?: number; className?: string; }

export function TobyLoginMascot({ size = 200, className = '' }: TobyLoginMascotProps) {
  return (
    <img
      src="/toby-login.webp?v=20261218-brand1"
      width={size}
      height={size}
      className={className}
      alt="Toby, the savings detective dog"
      loading="eager"
      decoding="async"
      style={{ display: "block", width: size, height: size, objectFit: "contain", flexShrink: 0, mixBlendMode: "screen" }}
    />
  );
}
