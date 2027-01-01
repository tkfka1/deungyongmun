// 모바일에서는 주 메뉴를 하단에, 보관함과 지원 공고를 상단에 둔다.
import { useEffect, useRef, useState } from 'react';
import { initial, type Profile } from './profilesApi';
import { Icon, type IconName } from './ui/Icon';
import { withHk } from './ui/hk';
import { href, type Page } from './ui/route';

export const NAV: { page: Page; sub?: string; label: string; icon: IconName }[] = [
  { page: 'jobs', label: '공고', icon: 'briefcase' },
  { page: 'profile', label: '포트폴리오', icon: 'user' },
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
  const [atTop, setAtTop] = useState(() => window.scrollY < 12);
  useEffect(() => {
    const scroll = () => setAtTop(window.scrollY < 12);
    window.addEventListener('scroll', scroll, { passive: true });
    scroll();
    return () => window.removeEventListener('scroll', scroll);
  }, []);
  const section = page === 'home' || page === 'tracker' ? 'jobs' : page;
  const menu = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 프로필을 추가하면 메뉴 항목도 초기화한다.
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
      <header className="dym-topbar" data-solid="" data-at-top={atTop}>
        <a className="dym-logo" href={href('home')}>
          <span lang="zh-Hant">登龍門</span>
          <span className="dym-logo__sub">등용문</span>
        </a>
        <nav aria-label="주 메뉴">
          <ul className="dym-topnav">
            {NAV.map((n) => (
              <li key={n.page}>
                <a href={href(n.page, n.sub)} aria-current={section === n.page ? 'page' : undefined}>
                  {n.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="dym-topbar__end">
          <nav aria-label="서류 및 지원" className="dym-header-tools">
            <a href={href('resume', 'list')} aria-current={page === 'resume' ? 'page' : undefined}>
              <Icon name="file" small />
              <span className="dym-header-label">이력서 보관함</span>
              {page === 'resume' && pending > 0 && (
                <span className="dym-topnav__count" title="검토 대기">
                  {pending}
                  <span className="hk-visually-hidden">건 검토 대기</span>
                </span>
              )}
            </a>
            <a href={href('tracker')} className="dym-tracker-nav" aria-current={page === 'tracker' ? 'page' : undefined}>
              <Icon name="chart" small />
              <span>지원 공고</span>
            </a>
            <a className="dym-interview-nav" href={href('interviews')} aria-current={page === 'interviews' ? 'page' : undefined} title="모의면접">
              <Icon name="message" small />
              <span className="dym-header-label">모의면접</span>
            </a>
          </nav>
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
          <a key={n.page} href={href(n.page, n.sub)} aria-current={section === n.page ? 'page' : undefined}>
            <Icon name={n.icon} />
            {n.label}
          </a>
        ))}
        <a href={href('interviews')} aria-current={page === 'interviews' ? 'page' : undefined}>
          <Icon name="message" />
          모의면접
        </a>
      </nav>
    </>
  );
}
