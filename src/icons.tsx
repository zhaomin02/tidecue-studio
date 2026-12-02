import type { ReactNode } from 'react';

const paths = {
  wave: <path d="M2.7 13c3.6 0 4.4-5.2 8.6-5.2 4.1 0 4.5 6.6 10 6.6" />,
  grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
  compass: <><circle cx="12" cy="12" r="9"/><path d="m15.6 8.4-2 5.2-5.2 2 2-5.2 5.2-2Z"/></>,
  mic: <><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6"/></>,
  screen: <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M7 21h10m-5-4v4"/></>,
  chat: <path d="M20 11.5a8 8 0 0 1-8 8H5l1.4-3A8 8 0 1 1 20 11.5ZM8 10h8m-8 4h5"/>,
  link: <><path d="M10 8l3-3a4 4 0 0 1 6 6l-3 3M14 16l-3 3a4 4 0 0 1-6-6l3-3m1 5 6-6"/></>,
  system: <><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="8" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="17" r="2"/></>,
  play: <path fill="currentColor" stroke="none" d="M7 4v16l13-8L7 4Z"/>,
  pause: <path d="M9 5v14m6-14v14"/>,
  stop: <rect x="6" y="6" width="12" height="12" rx="1"/>,
  next: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  check: <path d="m5 12 4 4L19 6"/>,
  file: <><path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h6"/></>,
  log: <><path d="m4 7 4 5-4 5m7 0h8"/></>,
  circle: <circle cx="12" cy="12" r="7"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  chevron: <path d="m6 9 6 6 6-6"/>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/></>,
  sound: <><path d="M5 10v4h4l5 4V6l-5 4H5Zm12-1c2 2 2 4 0 6m2-9c4 4 4 8 0 12"/></>,
  alert: <><path d="m12 3 9 17H3L12 3Zm0 6v4m0 3v.2"/></>,
  refresh: <><path d="M20 9a8 8 0 0 0-14-3L3 9m0-5v5h5m-4 6a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/></>,
};

export type IconName = keyof typeof paths;
export function Icon({name, size = 18}: {name: IconName; size?: number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] as ReactNode}</svg>;
}
