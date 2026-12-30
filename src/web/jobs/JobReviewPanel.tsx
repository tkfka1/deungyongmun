import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { JobInsight, JobPosting, JobReview } from '../../shared/job.js';
import { AgentProfile } from '../AgentRequest';
import { CopyField } from '../ui/CopyField';
import { Icon } from '../ui/Icon';
import { toast } from '../ui/hk';
import { errorMessage, jobsApi, JobsApiError } from './api';
import { defaultQuestion, reviewTask, scheduledReviewTask, summaryTask } from './muse';

const decisions = { recommend: '지원 추천', check: '확인 필요', pass: '보류' };

export function JobReviewPanel({ profileId, job, info, open }: { profileId: string; job: JobPosting; info?: JobInsight; open: boolean }) {
  const profile = useContext(AgentProfile);
  const [review, setReview] = useState<JobReview>();
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState('');
  const [standalone, setStandalone] = useState(false);
  const [saveError, setSaveError] = useState('');
  const preview = useRef<HTMLDetailsElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const controller = useRef<AbortController | null>(null);
  const pending = review?.pending;
  const answer = review?.answer;
  const question = draft ?? pending?.question ?? defaultQuestion;
  const prompt = standalone ? summaryTask(job, info, question) : reviewTask(profile, job.id, question);
  const schedule = `등용문 get_workspace로 프로필이 ${JSON.stringify(profile)}인지 확인하고 다르면 중단해 줘. ${scheduledReviewTask}`;

  const refresh = useCallback(async () => {
    controller.current?.abort();
    const ctrl = new AbortController();
    controller.current = ctrl;
    try {
      const next = await jobsApi.review(profileId, job.id, ctrl.signal);
      if (!ctrl.signal.aborted) {
        setReview(next);
        setError('');
      }
    } catch (e) {
      if (!ctrl.signal.aborted) setError(errorMessage(e));
    }
  }, [profileId, job.id]);

  // Muse를 별도 탭에서 사용한 뒤 돌아오면 열린 공고의 의견만 갱신한다.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 공고 수정 직후와 검토 패널을 열 때도 최신 상태를 읽는다.
  useEffect(() => {
    if (busy) return;
    const read = () => {
      if (!document.hidden) void refresh();
    };
    read();
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    const timer = pending ? window.setInterval(read, 30000) : undefined;
    return () => {
      controller.current?.abort();
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
      window.clearInterval(timer);
    };
  }, [refresh, open, busy, !!pending, job.updatedAt]);

  async function change(next: string | null) {
    if (!review || busy) return;
    setBusy(true);
    setSaveError('');
    try {
      const result = await jobsApi.requestReview(profileId, job.id, review.revision, next);
      setReview(result);
      setDraft(undefined);
      setCopied('');
      toast(next ? '정기 검토 목록에 추가했습니다.' : '검토 요청을 취소했습니다.');
    } catch (e) {
      if (e instanceof JobsApiError && e.status === 409) await refresh();
      setSaveError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    setManual(false);
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      if (!field.current || !preview.current) return;
      const alreadyOpen = preview.current.open;
      preview.current.open = true;
      field.current.focus({ preventScroll: true });
      field.current.select();
      try {
        if (!document.execCommand('copy')) {
          setManual(true);
          return;
        }
      } catch {
        setManual(true);
        return;
      }
      if (!alreadyOpen) preview.current.open = false;
    }
    setCopied(prompt);
    toast('복사했습니다. Muse 채팅에 붙여 넣으세요.');
  }

  return (
    <section id="job-review" aria-label="공고 검토" className="dym-job-detail__full dym-review-panel" hidden={!open && !answer && !pending && !saveError}>
      {answer && (
        <details key={answer.reviewedAt} className="dym-review-answer">
          <summary>
            {answer.outdated ? '이전 검토 · 다시 확인 필요' : decisions[answer.decision]}
            <time dateTime={answer.reviewedAt}>{new Date(answer.reviewedAt).toLocaleDateString('ko-KR')}</time>
          </summary>
          <p>
            <strong>판단 근거</strong> {answer.reason}
          </p>
          <p>
            <strong>확인할 점</strong> {answer.concern}
          </p>
          <p>
            <strong>다음 단계</strong> {answer.nextStep}
          </p>
        </details>
      )}
      {pending && (
        <div className="hk-cluster dym-review-pending">
          <strong>정기 검토 대기</strong>
          <span>{pending.question}</span>
          <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" disabled={busy} onClick={() => void change(null)}>
            요청 취소
          </button>
        </div>
      )}
      {open && (
        <>
          <div className="dym-review-heading">
            <label htmlFor="review-question" className="hk-label">
              Muse에 물어볼 내용
            </label>
            <button
              type="button"
              className="hk-btn hk-btn--ghost hk-btn--sm hk-btn--icon"
              onClick={() => void refresh()}
              disabled={busy}
              aria-label="의견 새로고침"
              title="의견 새로고침"
            >
              <Icon name="refresh" small />
            </button>
          </div>
          <div className="hk-field">
            <textarea
              className="hk-textarea"
              id="review-question"
              maxLength={500}
              rows={2}
              value={question}
              disabled={busy}
              onChange={(e) => {
                setDraft(e.target.value);
                setCopied('');
                setManual(false);
              }}
            />
          </div>
          <div className="hk-chips" role="group" aria-label="질문 방식">
            {['MCP 연결', '연결 없이'].map((label, i) => (
              <button
                key={label}
                type="button"
                className="hk-chip"
                aria-pressed={standalone === !!i}
                onClick={() => {
                  setStandalone(!!i);
                  setManual(false);
                  if (preview.current) preview.current.open = !!i;
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="hk-cluster dym-review-actions">
            <button className="hk-btn hk-btn--primary hk-btn--sm" type="button" disabled={!question.trim()} onClick={() => void copy()}>
              <Icon name={copied === prompt ? 'check' : 'copy'} small />
              {copied === prompt ? '복사됨' : '질문 복사'}
            </button>
            <a href="https://muse.ai/" target="_blank" rel="noopener noreferrer" className="hk-btn hk-btn--sm">
              Muse 열기 <Icon name="external" small />
            </a>
          </div>
          <details ref={preview}>
            <summary>복사할 내용</summary>
            <textarea
              ref={field}
              className="hk-textarea"
              aria-label="Muse에 붙여 넣을 문장"
              readOnly
              rows={6}
              value={prompt}
              onFocus={(e) => e.currentTarget.select()}
            />
            {manual && <p role="status">선택한 문장을 직접 복사해 주세요.</p>}
          </details>
          {!standalone && (
            <details>
              <summary>정기 검토</summary>
              <div className="hk-stack dym-review-schedule">
                <button
                  className="hk-btn hk-btn--sm"
                  type="button"
                  disabled={busy || !review || !question.trim() || question.trim() === pending?.question}
                  onClick={() => void change(question.trim())}
                >
                  {pending ? '질문 변경' : '정기 검토에 추가'}
                </button>
                <CopyField
                  label="처음 한 번 Muse에 붙여 넣을 예약 문구"
                  multiline
                  value={schedule}
                  action="예약 문구 복사"
                  copied="예약 문구를 복사했습니다. Muse 채팅에 붙여 넣으세요."
                />
              </div>
            </details>
          )}
        </>
      )}
      {(saveError || error) && <p role="alert">{saveError || error}</p>}
    </section>
  );
}
