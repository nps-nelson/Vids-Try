interface VidTryLogoProps {
  className?: string;
}

export function VidTryLogo({ className = 'w-10 h-10' }: VidTryLogoProps) {
  return (
    <svg
      viewBox="0 0 128 128"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="128" height="128" rx="28" fill="#050a14" />
      <rect
        x="4"
        y="4"
        width="120"
        height="120"
        rx="24"
        stroke="#05b97c"
        strokeOpacity="0.45"
        strokeWidth="4"
      />
      <path d="M44 36L92 64L44 92V36Z" fill="#05b97c" />
      <path d="M32 98H96" stroke="#05b97c" strokeWidth="8" strokeLinecap="round" />
    </svg>
  );
}
