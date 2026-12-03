// 홈: 맨 위 큰 배너는 「이어서 다듬기」(최근 이력서), 그 아래로 가로 카드 줄.
import { useEffect, useState } from 'react';
import type { JobPosting } from '../shared/job.js';
import type { ResumeRecord } from '../shared/resume.js';
import { api } from './api';
import { APPLICATION_STATUSES, type Application, jobsApi } from './jobs/api';
import { profileApi } from './profile/profileApi';
import { Match, PaperThumb, Row } from './ui/browse';
import { toast } from './ui/hk';
import { Icon } from './ui/Icon';
import { ErrorBanner } from './ui/parts';
import { go, href } from './ui/route';

const ACTIVE = APPLICATION_STATUSES.filter((s) => !['최종 합격', '불합격', '보류'].includes(s));

function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}

export function Home({ name, pending }: { name: string; pending: number }) {
  const [resumes, setResumes] = useState<ResumeRecord[] | null>(null);
  const [jobs, setJobs] = useState<JobPosting[]>([]);
  const [recent, setRecent] = useState<JobPosting[]>([]);
  const [apps, setApps] = useState<Application[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = '홈 · 登龍門';
    (async () => {
      const list = await api.resumes();
      setResumes(await Promise.all(list.slice(0, 12).map((r) => api.resume(r.id))));
      const [fit, latest, applications] = await Promise.all([jobsApi.list('all', '', 'fit'), jobsApi.list('new', '', 'recent'), jobsApi.applications()]);
      setJobs(fit.filter((j) => (j.fitScore ?? 0) > 0).slice(0, 15));
      setRecent(latest.slice(0, 15));
      setApps(applications);
    })().catch((e: Error) => setError(e.message));
  }, []);

  const newResume = async () => {
    try {
      const r = await profileApi.create('새 이력서');
      toast('새 이력서를 만들었습니다.');
      go('profile', r.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const hero = resumes?.[0] ?? null;
  const active = apps.filter((a) => ACTIVE.includes(a.status));

  return (
    <main id="main" className="dym-page dym-page--flush">
      <section className="dym-hero" aria-labelledby="hero-title">
        {hero && (
          <div className="dym-hero__art" aria-hidden="true">
            <PaperThumb data={hero.data} />
          </div>
        )}
        <div className="dym-hero__body">
          <p className="dym-hero__kicker">{hero ? '이어서 다듬기' : `${name}님, 환영합니다`}</p>
          <h1 id="hero-title">{hero ? hero.title : '용문에 오를 첫 이력서'}</h1>
          {hero ? (
            <>
              <p className="dym-hero__meta">
                <span>{ago(hero.updatedAt)} 고침</span>
                {pending > 0 && <strong>AI 제안 {pending}건 검토 대기</strong>}
                {jobs[0] && (
                  <span>
                    가장 잘 맞는 공고 <Match score={jobs[0].fitScore} />
                  </span>
                )}
              </p>
              <p className="dym-hero__desc">
                {hero.data.basics.headline ? `${hero.data.basics.headline}. ` : ''}고칠 문장을 고르면 AI가 그 문장만 다듬어 제안합니다. 수락하기 전에는 이력서가
                바뀌지 않습니다.
              </p>
            </>
          ) : (
            <p className="dym-hero__desc">이력서를 만들거나 가진 이력서 글을 붙여 넣으면, 여기서 AI와 함께 다듬고 공고에 맞출 수 있습니다.</p>
          )}
          <div className="dym-hero__actions">
            {hero ? (
              <a className="dym-play" href={href('resume', hero.id)}>
                <Icon name="play" />
                이어서 다듬기
              </a>
            ) : (
              <button className="dym-play" type="button" onClick={() => void newResume()}>
                <Icon name="plus" />새 이력서
              </button>
            )}
            <a className="dym-ghost" href={hero ? href('profile', hero.id) : href('profile', 'import')}>
              <Icon name={hero ? 'pencil' : 'upload'} />
              {hero ? '내용 편집' : '이력서 가져오기'}
            </a>
          </div>
        </div>
      </section>

      <div className="dym-rows">
        {error && (
          <div className="dym-page dym-page--narrow">
            <ErrorBanner message={error} onClose={() => setError(null)} />
          </div>
        )}

        <Row id="row-resumes" title="내 이력서" more={<a href={href('profile')}>모두 보기</a>}>
          {(resumes ?? []).map((r) => (
            <li key={r.id}>
              <a className="dym-card" href={href('resume', r.id)}>
                <div className="dym-card__art dym-card__art--paper">
                  <PaperThumb data={r.data} />
                </div>
                <div className="dym-card__info">
                  <span className="dym-card__title">{r.title}</span>
                  <span className="dym-card__meta">
                    <span>{ago(r.updatedAt)}</span>
                    <span className="dym-tag">{r.data.sections.reduce((n, s) => n + s.entries.reduce((m, e) => m + e.bullets.length, 0), 0)}문장</span>
                  </span>
                </div>
              </a>
            </li>
          ))}
          <li>
            <button className="dym-card dym-card--add" type="button" onClick={() => void newResume()}>
              <Icon name="plus" />새 이력서
            </button>
          </li>
        </Row>

        {active.length > 0 && (
          <Row id="row-apps" title="지원 진행 중" more={<a href={href('tracker')}>지원 현황</a>}>
            {active.map((a) => {
              const step = ACTIVE.indexOf(a.status) + 1;
              return (
                <li key={a.id}>
                  <a className="dym-card" href={href('tracker')}>
                    <div className="dym-card__art">
                      <span className="dym-card__mark" aria-hidden="true">
                        門
                      </span>
                      <span className="dym-card__brand">{a.company}</span>
                      <span className="dym-card__sub">{a.title}</span>
                    </div>
                    <div className="dym-progress" role="img" aria-label={`${ACTIVE.length}단계 중 ${step}단계`}>
                      <span style={{ inlineSize: `${(step / ACTIVE.length) * 100}%` }} />
                    </div>
                    <div className="dym-card__info">
                      <span className="dym-card__title">{a.status}</span>
                      <span className="dym-card__meta">
                        {a.nextStep ? `다음: ${a.nextStep}` : a.appliedAt ? `지원일 ${a.appliedAt}` : '다음 할 일을 적어 두세요'}
                      </span>
                    </div>
                  </a>
                </li>
              );
            })}
          </Row>
        )}

        <Row id="row-fit" title="내 이력서와 잘 맞는 공고" more={<a href={href('jobs')}>공고 모두 보기</a>}>
          {jobs.map((j) => (
            <li key={j.id}>
              <a className="dym-card" href={href('jobs', j.id)}>
                <div className="dym-card__art">
                  <span className="dym-card__mark" aria-hidden="true">
                    龍
                  </span>
                  <span className="dym-card__brand">{j.company}</span>
                  <span className="dym-card__sub">{j.title}</span>
                </div>
                <div className="dym-card__info">
                  <span className="dym-card__meta">
                    <Match score={j.fitScore} />
                    {j.experience && <span className="dym-tag">{j.experience}</span>}
                  </span>
                  <span className="dym-card__meta">{j.location ?? ''}</span>
                </div>
              </a>
            </li>
          ))}
          <li>
            <a className="dym-card dym-card--add" href={href('jobs')}>
              <Icon name="download" />
              {jobs.length ? '공고 더 모으기' : '공고 모으기'}
            </a>
          </li>
        </Row>

        {recent.length > 0 && (
          <Row id="row-new" title="새로 들어온 공고">
            {recent.map((j) => (
              <li key={j.id}>
                <a className="dym-card" href={href('jobs', j.id)}>
                  <div className="dym-card__art">
                    <span className="dym-card__mark" aria-hidden="true">
                      登
                    </span>
                    <span className="dym-card__brand">{j.company}</span>
                    <span className="dym-card__sub">{j.title}</span>
                  </div>
                  <div className="dym-card__info">
                    <span className="dym-card__meta">
                      <Match score={j.fitScore} />
                      <span>{ago(j.createdAt)}</span>
                    </span>
                  </div>
                </a>
              </li>
            ))}
          </Row>
        )}
      </div>
    </main>
  );
}
