// Small line icons, drawn in the current text colour.
import type { ReactNode } from 'react';

function Icon({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const SettingsIcon = () => (
  <Icon>
    <path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4" />
    <circle cx="16" cy="6" r="2" /><circle cx="8" cy="12" r="2" /><circle cx="14" cy="18" r="2" />
  </Icon>
);

export const TranscriptIcon = () => (
  <Icon><path d="M5 5h14v11H10l-5 4z" /><path d="M9 9h6M9 12h4" /></Icon>
);

export const FlipIcon = () => (
  <Icon><path d="M4 9a8 8 0 0 1 14-3l2 2M20 15a8 8 0 0 1-14 3l-2-2" /><path d="M20 4v4h-4M4 20v-4h4" /></Icon>
);

export const MicIcon = () => (
  <Icon size={16}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></Icon>
);

export const LockIcon = () => (
  <Icon size={16}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></Icon>
);

export const CloseIcon = () => <Icon><path d="M6 6l12 12M18 6L6 18" /></Icon>;

export const StopIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect width="14" height="14" rx="3" fill="currentColor" /></svg>
);

/** The app's mark: a face with a caption under it. */
export const Logo = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="8" fill="#17233b" />
    <circle cx="16" cy="11" r="4.2" fill="none" stroke="#4cd07d" strokeWidth="2" />
    <rect x="6.5" y="18" width="19" height="7.5" rx="2.5" fill="#fff" />
    <path d="M10 21.7h12" stroke="#17233b" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const FullscreenIcon = () => (
  <Icon><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></Icon>
);

export const ExitFullscreenIcon = () => (
  <Icon><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></Icon>
);
