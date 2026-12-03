// 해시 주소로 화면을 고른다.
// #/home, #/resume/<id>, #/jobs, #/jobs/<id>, #/tracker, #/profile, #/profile/<id>, #/profile/import, #/settings, #/welcome, #/profiles
import { useEffect, useState } from 'react';

export type Page = 'home' | 'resume' | 'jobs' | 'tracker' | 'profile' | 'settings' | 'welcome' | 'profiles';
const PAGES: Page[] = ['home', 'resume', 'jobs', 'tracker', 'profile', 'settings', 'welcome', 'profiles'];

export interface Route {
  page: Page;
  /** 화면 안의 하위 주소 (예: 공고 id) */
  sub: string | null;
}

export function parseRoute(hash: string): Route {
  const [first, ...rest] = hash.replace(/^#\/?/, '').split('/');
  const page = PAGES.includes(first as Page) ? (first as Page) : 'home';
  const sub = rest.length && rest[0] ? decodeURIComponent(rest.join('/')) : null;
  return { page, sub };
}

export const href = (page: Page, sub?: string | null) => `#/${page}${sub ? `/${encodeURIComponent(sub)}` : ''}`;

export function go(page: Page, sub?: string | null, { replace = false } = {}) {
  const next = href(page, sub);
  if (replace) window.location.replace(next);
  else window.location.hash = next;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
