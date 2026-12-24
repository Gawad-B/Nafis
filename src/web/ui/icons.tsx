// One icon set: 24 box, 1.5 px round stroke, currentColor. Decorative, so always beside a word.
const PATHS = {
  overview: 'M4 4h6.5v7H4zM13.5 4H20v4.5h-6.5zM13.5 11.5H20V20h-6.5zM4 14h6.5v6H4z',
  bed: 'M3 18.5v-12M3 15h18v3.5M3 11.5h18V15M7 11.5v-3h5a3 3 0 0 1 3 3',
  queue: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  patient: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4.5 20.5a7.5 7.5 0 0 1 15 0',
  triage: 'M6.5 3v5a4 4 0 0 0 8 0V3M6.5 3H5M14.5 3H16M10.5 12v3.5a5 5 0 0 0 10 0V14M20.5 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
  ai: 'M7 7h10v10H7zM10 10.5h4v3h-4zM9.5 7V3.5M14.5 7V3.5M9.5 20.5V17M14.5 20.5V17M7 9.5H3.5M7 14.5H3.5M20.5 9.5H17M20.5 14.5H17',
  practice: 'M9 3.5h6v3H9zM9 5H5.5v15.5h13V5H15M8.5 13l2.3 2.3 4.7-4.8',
  sealed: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 14.5v2',
  staff: 'M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.2a6.5 6.5 0 0 1 3.5 5.8',
  equipment: 'M3 12.5h4l2.5-7 5 13 2.5-6h4',
  simulation: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M10 8.5l5.5 3.5-5.5 3.5z',
  zones: 'M12 3l9 5-9 5-9-5zM3 12.5l9 5 9-5M3 16.5l9 5 9-5',
  layout: 'M4 4h16v16H4zM4 10h16M10 10v10',
  quality: 'M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6zM8.8 12l2.3 2.3 4.2-4.3',
  data: 'M12 8.5c4.1 0 7.5-1.2 7.5-2.8S16.1 3 12 3 4.5 4.2 4.5 5.7 7.9 8.5 12 8.5M4.5 5.7v12.6c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7V5.7M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 7.5V12l3 2',
  alert: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  arrow: 'M4 12h16M14 6l6 6-6 6',
  building: 'M4 21V4.5h11V21M15 10h5v11M2.5 21h19M9.5 8v5M7 10.5h5M8 21v-3.5h3V21',
  close: 'M6 6l12 12M18 6L6 18',
  cleaning: 'M11 3l1.8 5.2L18 10l-5.2 1.8L11 17l-1.8-5.2L4 10l5.2-1.8zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'} width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
