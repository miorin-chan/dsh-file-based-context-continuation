import type { ReactNode } from 'react'

interface IconProps {
  readonly size?: number
  readonly className?: string
}

/**
 * Context theme icon: an outline bookmark ribbon marking where a piece of work
 * left off. Drawn with the 1.3px stroke of the native Medium outline icons so it
 * sits beside them in menus, settings rows, and the sidebar.
 * Every non-Fork surface (workbench, sidebar tab, menus, settings) uses it.
 */
export function ContextIcon({ size, className }: IconProps = {}): ReactNode {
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
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
        d="M4.5 1.75h7a1 1 0 0 1 1 1v11.1l-4.5-3.2-4.5 3.2V2.75a1 1 0 0 1 1-1Z"
      />
    </svg>
  )
}

/**
 * Continue-from-context action icon: a solid miniature of the {@link ContextIcon}
 * bookmark paired with the lower-right shrunk Fork geometry shared with
 * `@miorin/dsh-session-mention` and `@miorin/dsh-session-distill`.
 * Reserved for the Fork action that opens a new session from context records.
 */
export function ContextContinueIcon({ size, className }: IconProps = {}): ReactNode {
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
        d="M2 .8h4a.5.5 0 0 1 .5.5v5.65a.3.3 0 0 1-.47.25L4 5.85 1.97 7.2a.3.3 0 0 1-.47-.25V1.3a.5.5 0 0 1 .5-.5Z"
      />
      <g stroke="currentColor" strokeLinecap="round">
        <path d="M3.5 9.5H8q1.1 0 2.1-1l2.2-2.1M8 9.5q1.1 0 2.1 1l2.2 2.1" />
        <circle cx="13.25" cy="5.5" r="1.35" />
        <circle cx="13.25" cy="13.5" r="1.35" />
      </g>
    </svg>
  )
}
