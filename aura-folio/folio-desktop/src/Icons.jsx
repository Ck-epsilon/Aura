const paths = {
  plus: <><path d="M12 5v14M5 12h14" /></>,
  folder: <><path d="M3.5 7.5h6l2-2h9v13h-17z" /><path d="M3.5 9.5h17" /></>,
  file: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v5h4M9 12h6M9 16h6" /></>,
  statement: <><path d="M5 5h14v11H9l-4 4z" /><path d="M9 9h6M9 12h4" /></>,
  link: <><path d="M10 14l4-4" /><path d="M8.5 16.5l-1 1a3.5 3.5 0 0 1-5-5l3-3a3.5 3.5 0 0 1 5 0" transform="translate(3 1)" /><path d="M15.5 7.5l1-1a3.5 3.5 0 0 1 5 5l-3 3a3.5 3.5 0 0 1-5 0" transform="translate(-3 -1)" /></>,
  shield: <><path d="M12 3l8 3v6c0 5-4 8-8 10-4-2-8-5-8-10V6z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>,
  scales: <><path d="M12 3v18M7 21h10M4 7h16M6 7l-3 7h6zM18 7l-3 7h6z" /></>,
  evidence: <><path d="M7 4h10v17H7zM4 7v14h11" /><path d="M10 9h4M10 13h4M10 17h2" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /><path d="M12 1v3M12 20v3M1 12h3M20 12h3" /></>,
  hypothesis: <><path d="M9 18h6M10 22h4" /><path d="M8.5 14.5a7 7 0 1 1 7 0c-1 .8-1.5 1.5-1.5 2.5h-4c0-1-.5-1.7-1.5-2.5z" /></>,
  check: <><path d="M5 12.5l4.5 4.5L19 7" /></>,
  x: <><path d="M6 6l12 12M18 6L6 18" /></>,
  alert: <><path d="M12 3l10 18H2z" /><path d="M12 9v5M12 17v1" /></>,
  chevron: <><path d="M9 6l6 6-6 6" /></>,
  arrowDown: <><path d="M12 4v16M6 14l6 6 6-6" /></>,
  arrowUp: <><path d="M12 20V4M6 10l6-6 6 6" /></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" /></>,
  seal: <><path d="M12 2l2.6 2 3.3-.3.8 3.2 2.7 1.9-1.3 3.1 1.3 3.1-2.7 1.9-.8 3.2-3.3-.3-2.6 2-2.6-2-3.3.3-.8-3.2L2.6 16l1.3-3.1L2.6 9.8l2.7-1.9.8-3.2 3.3.3z" /><path d="M8 12l2.6 2.6L16 9" /></>,
  refresh: <><path d="M20 11a8 8 0 0 0-14.5-4M4 4v5h5M4 13a8 8 0 0 0 14.5 4M20 20v-5h-5" /></>,
  dot: <><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  book: <><path d="M4 5c3-1 5-1 8 1 3-2 5-2 8-1v14c-3-1-5-1-8 1-3-2-5-2-8-1z" /><path d="M12 6v14M7 9h2M15 9h2M7 12h2M15 12h2" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" /></>,
  moon: <><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z" /></>,
  monitor: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>,
};

export function Icon({ name, size = 18, strokeWidth = 1.8, className = '' }) {
  return (
    <svg
      className={`icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] ?? paths.dot}
    </svg>
  );
}
