// 해시 주소로 화면을 고른다.
// #/profile은 경력 기록, #/resume 아래는 이력서 목록·편집·가져오기·다듬기.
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
  if (page === 'profile' && sub) {
    if (sub === 'career') return { page, sub: null };
    return { page: 'resume', sub: sub === 'import' ? sub : `edit/${sub}` };
  }
  return { page, sub };
}

export function href(page: Page, sub?: string | null) {
  if (page === 'resume' && sub?.startsWith('edit/')) return `#/resume/edit/${encodeURIComponent(sub.slice(5))}`;
  return `#/${page}${sub ? `/${encodeURIComponent(sub)}` : ''}`;
}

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
