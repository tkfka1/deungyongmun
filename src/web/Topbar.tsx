// 상단 바: 로고, 메뉴, 프로필 메뉴. 스크롤하면 바탕이 채워진다. 모바일에서는 아래 탭 바를 쓴다.
import { useEffect, useRef, useState } from 'react';
import { initial, type Profile } from './profilesApi';
import { Icon, type IconName } from './ui/Icon';
import { withHk } from './ui/hk';
import { href, type Page } from './ui/route';

export const NAV: { page: Page; sub?: string; label: string; icon: IconName }[] = [
  { page: 'home', label: '홈', icon: 'home' },
  { page: 'resume', sub: 'list', label: '이력서', icon: 'file' },
  { page: 'jobs', label: '공고', icon: 'briefcase' },
  { page: 'tracker', label: '지원 현황', icon: 'chart' },
  { page: 'profile', label: '내 경력', icon: 'user' },
];

export function Topbar({
  page,
  me,
  others,
  pending,
  onSwitch,
  onManage,
  onLeave,
}: {
  page: Page;
  me: Profile;
  others: Profile[];
  pending: number;
  onSwitch: (p: Profile) => void;
  onManage: () => void;
  onLeave: () => void;
}) {
  const [solid, setSolid] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const on = () => setSolid(window.scrollY > 8);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);

  useEffect(() => {
    if (menu.current) {
      const el = menu.current;
      withHk((hk) => hk.initMenus(el.parentElement ?? el));
    }
  }, [others.length]);

  return (
    <>
      <a className="hk-skip-link" href="#main">
        본문으로 건너뛰기
      </a>
      <header className="dym-topbar" data-solid={solid || page !== 'home' ? '' : undefined}>
        <a className="dym-logo" href={href('home')}>
          <span lang="zh-Hant">登龍門</span>
          <span className="dym-logo__sub">등용문</span>
        </a>
        <nav aria-label="주 메뉴">
          <ul className="dym-topnav">
            {NAV.map((n) => (
              <li key={n.page}>
                <a href={href(n.page, n.sub)} aria-current={page === n.page ? 'page' : undefined}>
                  {n.label}
                  {n.page === 'resume' && pending > 0 && (
                    <span className="dym-topnav__count">
                      {pending}
                      <span className="hk-visually-hidden">건 검토 대기</span>
                    </span>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="dym-topbar__end">
          <a className="hk-btn hk-btn--icon" href={href('settings')} aria-label="설정" data-hk-tooltip="">
            <Icon name="settings" />
          </a>
          <button
            className="dym-avatar-btn"
            type="button"
            popoverTarget="profile-menu"
            aria-haspopup="menu"
            aria-expanded="false"
            aria-label={`프로필 메뉴: ${me.name}`}
          >
            <span className={`dym-face-sm dym-face--${me.color}`} aria-hidden="true">
              {initial(me.name)}
            </span>
            <Icon name="chevron-down" small />
          </button>
          <div className="hk-menu" id="profile-menu" popover="auto" role="menu" aria-label="프로필" ref={menu}>
            {others.map((p) => (
              <button key={p.id} className="hk-menu__item" type="button" role="menuitem" onClick={() => onSwitch(p)}>
                <span className={`dym-face-sm dym-face--${p.color}`} aria-hidden="true">
                  {initial(p.name)}
                </span>
                {p.name}
                {p.locked && <Icon name="lock" small />}
              </button>
            ))}
            <button className="hk-menu__item" type="button" role="menuitem" onClick={onManage}>
              <Icon name="users" small />
              프로필 관리
            </button>
            <a className="hk-menu__item" role="menuitem" href={href('settings')}>
              <Icon name="settings" small />
              설정
            </a>
            <button className="hk-menu__item" type="button" role="menuitem" onClick={onLeave}>
              <Icon name="logout" small />
              프로필 나가기
            </button>
          </div>
        </div>
      </header>
      <nav className="dym-tabbar" aria-label="아래 메뉴">
        {NAV.map((n) => (
          <a key={n.page} href={href(n.page, n.sub)} aria-current={page === n.page ? 'page' : undefined}>
            <Icon name={n.icon} />
            {n.label}
          </a>
        ))}
      </nav>
    </>
  );
}
