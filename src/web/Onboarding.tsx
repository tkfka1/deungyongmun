// 처음 접속했을 때의 설정: 시작 방법, 내 기본 정보(프로필), AI 연결.
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Basics } from '../shared/resume.js';
import { aiApi, type ProviderView } from './aiApi';
import { toast } from './ui/hk';
import { Icon } from './ui/Icon';
import { ErrorBanner } from './ui/parts';
import { go } from './ui/route';

type Start = 'write' | 'import' | 'explore';

export interface OnboardingState {
  done: boolean;
  profile: Basics | null;
  hasOwnResume: boolean;
}

async function call<T>(method: string, body?: unknown): Promise<T> {
  const res = await fetch('/api/onboarding', {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    window.location.href = '/login';
    throw new Error('로그인이 필요합니다.');
  }
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) throw new Error((data as { error?: string } | undefined)?.error ?? `요청 실패 (${res.status})`);
  return data as T;
}

export const onboardingApi = {
  get: () => call<OnboardingState>('GET'),
  finish: (body: { start: Start; removeSample: boolean; basics?: Basics }) =>
    call<{ resume: { id: string; title: string } | null; removedSample: boolean }>('POST', body),
  reset: () => call<void>('DELETE'),
};

const STARTS: { id: Start; title: string; desc: string }[] = [
  { id: 'write', title: '새로 쓰기', desc: '기본 정보를 넣고 빈 이력서에서 시작합니다.' },
  { id: 'import', title: '가진 이력서 가져오기', desc: '워드, 한글, PDF, 채용 사이트의 이력서 글을 붙여 넣으면 AI가 정리합니다.' },
  { id: 'explore', title: '예시로 먼저 둘러보기', desc: '가상 인물의 예시 이력서로 기능을 써 봅니다. 나중에 내 이력서를 만들 수 있습니다.' },
];

export function Onboarding({
  initial,
  profileName,
  providers,
  onProvidersChange,
  onDone,
}: {
  initial: OnboardingState;
  /** 고른 프로필 이름. 기본 정보의 이름 칸을 미리 채운다. */
  profileName: string;
  providers: ProviderView[];
  onProvidersChange: () => Promise<unknown> | void;
  onDone: () => void;
}) {
  const [start, setStart] = useState<Start>(initial.hasOwnResume ? 'explore' : 'write');
  const [removeSample, setRemoveSample] = useState(true);
  const p = initial.profile;
  const [name, setName] = useState(p?.name ?? profileName);
  const [headline, setHeadline] = useState(p?.headline ?? '');
  const [email, setEmail] = useState(p?.email ?? '');
  const [phone, setPhone] = useState(p?.phone ?? '');
  const [links, setLinks] = useState((p?.links ?? []).join('\n'));
  const [nameError, setNameError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const local = useMemo(() => providers.filter((x) => x.kind !== 'api' && x.installed), [providers]);
  const enabled = providers.filter((x) => x.enabled);

  useEffect(() => {
    document.title = '처음 설정 · 등용문';
  }, []);

  const toggleAi = async (x: ProviderView, on: boolean) => {
    setAiBusy(x.id);
    setError(null);
    try {
      await aiApi.saveProvider(x.id, { enabled: on });
      if (on && !enabled.some((e) => e.isDefault)) await aiApi.setDefault(x.id);
      await onProvidersChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAiBusy(null);
    }
  };

  const makeDefault = async (x: ProviderView) => {
    setAiBusy(x.id);
    try {
      await aiApi.setDefault(x.id);
      await onProvidersChange();
    } finally {
      setAiBusy(null);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (start === 'write' && !name.trim()) {
      setNameError(true);
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const basics: Basics | undefined =
        start === 'write'
          ? {
              name: name.trim(),
              ...(headline.trim() && { headline: headline.trim() }),
              ...(email.trim() && { email: email.trim() }),
              ...(phone.trim() && { phone: phone.trim() }),
              links: links
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean),
            }
          : undefined;
      const r = await onboardingApi.finish({ start, removeSample: start !== 'explore' && removeSample, basics });
      onDone();
      if (start === 'write' && r.resume) {
        toast('내 이력서를 만들었습니다. 경력과 프로젝트를 채워 주세요.');
        go('profile', r.resume.id, { replace: true });
      } else if (start === 'import') {
        go('profile', 'import', { replace: true });
      } else {
        toast('예시 이력서로 시작합니다. 문장을 눌러 체크해 보세요.');
        go('resume', null, { replace: true });
      }
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const skip = async () => {
    setBusy(true);
    try {
      await onboardingApi.finish({ start: 'explore', removeSample: false });
      onDone();
      go('resume', null, { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <main id="main" className="dym-page dym-page--narrow">
      <div className="hk-page-header">
        <div className="hk-page-header__text">
          <h1 className="dym-display">등용문에 오신 것을 환영합니다</h1>
          <p className="hk-page-header__desc">세 가지만 정하면 바로 쓸 수 있습니다. 나중에 설정과 내 경력에서 언제든 바꿀 수 있습니다.</p>
        </div>
      </div>

      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}

      <form className="hk-stack hk-prose-width dym-settings" onSubmit={(e) => void submit(e)} noValidate>
        <section className="hk-panel" aria-labelledby="onb-start">
          <h2 className="hk-panel__title" id="onb-start">
            1. 어떻게 시작할까요
          </h2>
          <fieldset className="hk-fieldset">
            <legend className="hk-visually-hidden">시작 방법</legend>
            <div className="hk-stack hk-gap-0">
              {STARTS.map((s) => (
                <label key={s.id} className="hk-check hk-check--row">
                  <input type="radio" name="start" value={s.id} checked={start === s.id} onChange={() => setStart(s.id)} />
                  <span>
                    {s.title}
                    <span className="hk-row-desc">{s.desc}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {start !== 'explore' && (
            <label className="hk-check">
              <input type="checkbox" checked={removeSample} onChange={(e) => setRemoveSample(e.target.checked)} />
              예시 이력서(가상 인물) 지우기
            </label>
          )}
        </section>

        {start === 'write' && (
          <section className="hk-panel" aria-labelledby="onb-profile">
            <h2 className="hk-panel__title" id="onb-profile">
              2. 내 기본 정보
            </h2>
            <p className="hk-text-ui hk-text-muted">이력서 맨 위에 들어갑니다. 저장해 두고 새 이력서를 만들 때마다 채워 넣습니다. 이 컴퓨터에만 저장됩니다.</p>
            <div className="dym-two">
              <div className="hk-field">
                <label className="hk-label" htmlFor="onb-name">
                  이름
                </label>
                <input
                  ref={nameRef}
                  className="hk-input"
                  id="onb-name"
                  value={name}
                  maxLength={100}
                  autoComplete="name"
                  aria-invalid={nameError || undefined}
                  aria-describedby={nameError ? 'onb-name-error' : undefined}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (e.target.value.trim()) setNameError(false);
                  }}
                />
                {nameError && (
                  <p className="hk-error-text" id="onb-name-error">
                    이름을 입력해 주세요. 이력서 맨 위에 표시됩니다.
                  </p>
                )}
              </div>
              <div className="hk-field">
                <label className="hk-label" htmlFor="onb-headline">
                  한 줄 소개 <span className="hk-label__optional">(선택)</span>
                </label>
                <input
                  className="hk-input"
                  id="onb-headline"
                  value={headline}
                  maxLength={200}
                  placeholder="예: 백엔드 개발자 · 경력 4년"
                  onChange={(e) => setHeadline(e.target.value)}
                />
              </div>
              <div className="hk-field">
                <label className="hk-label" htmlFor="onb-email">
                  이메일 <span className="hk-label__optional">(선택)</span>
                </label>
                <input
                  className="hk-input"
                  id="onb-email"
                  type="email"
                  value={email}
                  maxLength={200}
                  autoComplete="email"
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="hk-field">
                <label className="hk-label" htmlFor="onb-phone">
                  전화번호 <span className="hk-label__optional">(선택)</span>
                </label>
                <input
                  className="hk-input"
                  id="onb-phone"
                  type="tel"
                  value={phone}
                  maxLength={50}
                  autoComplete="tel"
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
            </div>
            <div className="hk-field">
              <label className="hk-label" htmlFor="onb-links">
                링크 <span className="hk-label__optional">(선택)</span>
              </label>
              <textarea
                className="hk-textarea"
                id="onb-links"
                value={links}
                aria-describedby="onb-links-help"
                placeholder={'github.com/아이디\nblog.example.com'}
                onChange={(e) => setLinks(e.target.value)}
              />
              <p className="hk-help" id="onb-links-help">
                한 줄에 하나씩 적어 주세요.
              </p>
            </div>
          </section>
        )}

        <section className="hk-panel" aria-labelledby="onb-ai">
          <h2 className="hk-panel__title" id="onb-ai">
            {start === 'write' ? '3' : '2'}. AI 연결
          </h2>
          {local.length > 0 ? (
            <>
              <p className="hk-text-ui hk-text-muted">
                이 컴퓨터에 설치된 AI CLI를 찾았습니다. 쓸 것을 켜 주세요. 각자의 구독 사용량에 포함되고, 도구를 끈 채 빈 임시 폴더에서 실행합니다.
              </p>
              <div className="hk-stack hk-gap-0">
                {local.map((x) => (
                  <div key={x.id} className="dym-provider">
                    <label className="hk-switch hk-switch--row">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={x.enabled}
                        disabled={aiBusy === x.id}
                        onChange={(e) => void toggleAi(x, e.target.checked)}
                      />
                      <span>
                        <span className="dym-provider__name">
                          {x.label}
                          {x.isDefault && <span className="hk-badge hk-badge--accent">기본</span>}
                        </span>
                        <span className="hk-row-desc">{x.plan}</span>
                      </span>
                    </label>
                    {x.enabled && !x.isDefault && (
                      <div>
                        <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" onClick={() => void makeDefault(x)}>
                          기본으로 쓰기
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="hk-text-ui hk-text-muted">
              이 컴퓨터에서 AI CLI를 찾지 못했습니다. 다 마친 뒤 설정에서 API 키를 넣거나, Claude Code·Codex·Gemini CLI·Kiro CLI 같은 CLI를 설치하고 로그인해
              주세요.
            </p>
          )}
          {enabled.length === 0 && local.length > 0 && <p className="hk-text-ui hk-text-warning">AI 없이도 이력서 편집과 PDF는 쓸 수 있습니다.</p>}
        </section>

        <div className="hk-cluster">
          <button className="hk-btn hk-btn--primary" type="submit" aria-busy={busy || undefined}>
            <Icon name="check" small />
            {start === 'write' ? '내 이력서 만들기' : start === 'import' ? '이력서 가져오러 가기' : '예시로 시작하기'}
          </button>
          <button className="hk-btn hk-btn--ghost" type="button" disabled={busy} onClick={() => void skip()}>
            나중에 하기
          </button>
        </div>
      </form>
    </main>
  );
}
