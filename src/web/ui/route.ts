// 해시 주소로 화면을 고른다.
// #/profile은 경력 기록, #/resume 아래는 이력서 목록·편집·가져오기·다듬기.
import { useEffect, useState, useRef, type RefObject } from 'react';

export type Page = 'home' | 'resume' | 'jobs' | 'tracker' | 'profile' | 'settings' | 'welcome' | 'profiles';
const PAGES: Page[] = ['home', 'resume', 'jobs', 'tracker', 'profile', 'settings', 'welcome', 'profiles'];

export interface Route {
  page: Page;
  /** 화면 안의 하위 주소 (예: 공고 id) */
  sub: string | null;
  jobId?: string;
}

export function parseRoute(hash: string): Route {
  const [path, query] = hash.replace(/^#\/?/, '').split('?', 2);
  const [first, ...rest] = path!.split('/');
  const page = PAGES.includes(first as Page) ? (first as Page) : 'home';
  const sub = rest.length && rest[0] ? decodeURIComponent(rest.join('/')) : null;
  if (page === 'profile' && sub) {
    if (sub === 'career') return { page, sub: null };
    return { page: 'resume', sub: sub === 'import' ? sub : `edit/${sub}` };
  }
  const jobId = page === 'resume' && sub ? new URLSearchParams(query).get('job') : null;
  return jobId ? { page, sub, jobId } : { page, sub };
}

export function href(page: Page, sub?: string | null, jobId?: string | null) {
  const path =
    page === 'resume' && sub?.startsWith('edit/')
      ? `#/resume/edit/${encodeURIComponent(sub.slice(5))}`
      : `#/${page}${sub ? `/${encodeURIComponent(sub)}` : ''}`;
  return page === 'resume' && sub && jobId ? `${path}?job=${encodeURIComponent(jobId)}` : path;
}

export function go(page: Page, sub?: string | null, { replace = false, jobId }: { replace?: boolean; jobId?: string } = {}) {
  const next = href(page, sub, jobId);
  if (replace) window.location.replace(next);
  else window.location.hash = next;
}

export type LeaveGuard = RefObject<(() => Promise<boolean>) | null>;

export function useRoute() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const beforeLeave: LeaveGuard = useRef(null);
  useEffect(() => {
    const index = () => window.navigation?.currentEntry?.index;
    let current = window.location.href;
    let position = index();
    let asking = false;
    const on = async () => {
      if (asking || window.location.href === current) return;
      if (beforeLeave.current) {
        asking = true;
        const leave = await beforeLeave.current();
        asking = false;
        if (!leave) {
          // 뒤로 가기를 취소할 때 이전 화면의 방문 기록도 보존한다.
          const target = index();
          if (position != null && target != null && target !== position) history.go(position - target);
          else history.replaceState(history.state, '', current);
          return;
        }
      }
      current = window.location.href;
      position = index();
      setRoute(parseRoute(window.location.hash));
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return { route, beforeLeave };
}
