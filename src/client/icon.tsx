import type { ReactNode } from 'react'

/**
 * Context-file continuation icon: dog-eared document silhouette with transparent
 * fold/line cutouts paired with the lower-right shrunk Fork geometry shared
 * with `@miorin/dsh-session-mention` and `@miorin/dsh-session-distill`.
 */
export function ContextContinueIcon({
  size,
  className,
}: {
  readonly size?: number
  readonly className?: string
} = {}): ReactNode {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      className={className}
      fill="none"
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M2.2 0.8h3.4l2.1 2.1v3.7a.7.7 0 0 1-.7.7H2.2a.7.7 0 0 1-.7-.7V1.5a.7.7 0 0 1 .7-.7Zm3.05.9v1.55H6.8Zm-2.55 1.8h1.8v.65H2.7Zm0 1.4h3.6v.65H2.7Z"
      />
      <g stroke="currentColor" strokeLinecap="round">
        <path d="M3.5 9.5H8q1.1 0 2.1-1l2.2-2.1M8 9.5q1.1 0 2.1 1l2.2 2.1" />
        <circle cx="13.25" cy="5.5" r="1.35" />
        <circle cx="13.25" cy="13.5" r="1.35" />
      </g>
    </svg>
  )
}
