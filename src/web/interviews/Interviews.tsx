import { useContext, useEffect, useRef, useState } from 'react';
import { interviewCriteria, type MockInterview, type MockInterviewSummary, type NewMockInterview } from '../../shared/mockInterview';
import { AgentProfile } from '../AgentRequest';
import { api, request, type McpOAuthStatus } from '../api';
import { errorMessage } from '../jobs/api';
import { museUrl, workspaceCheck } from '../muse';
import { CopyField } from '../ui/CopyField';
import { useDialogs } from '../ui/dialogs';
import { toast } from '../ui/hk';
import { Icon } from '../ui/Icon';
import { ErrorBanner } from '../ui/parts';
import { go, href, type Route } from '../ui/route';
import { InterviewForm } from './InterviewForm';
import { InterviewReport } from './InterviewReport';
import './interviews.css';

const path = '/api/mock-interviews';
const date = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function title(record: MockInterviewSummary) {
  return [record.company, record.title].filter(Boolean).join(' · ') || record.focus || record.kind + ' 면접';
}
function metadata(record: MockInterviewSummary) {
  return [record.kind + ' 면접', '질문 ' + record.questionCount + '개', date.format(new Date(record.completedAt ?? record.createdAt))].join(' · ');
}
function Connection({ oauth }: { oauth: McpOAuthStatus | null }) {
  if (!oauth) return <a href={href('settings')}>Muse 연결 확인</a>;
  const grants = oauth.grants.filter((grant) => grant.muse);
  const canWrite = grants.some((grant) => grant.write);
  return (
    <div className="dym-interview-connection">
      <div className="hk-cluster">
        <strong>{canWrite ? 'Muse 연결됨' : grants.length ? 'Muse 읽기 전용' : 'Muse 연결 필요'}</strong>
        <a href={href('settings')}>MCP 연결 설정</a>
      </div>
      {!canWrite &&
        (oauth.issuer ? (
          <>
            <p>
              {grants.length
                ? '기존 연결을 해제한 뒤 수정 권한을 허용해 다시 연결하세요.'
                : 'Muse의 맞춤 커넥터에 이 주소를 등록하고 승인 화면에서 수정 권한을 선택하세요.'}
            </p>
            <CopyField label="MCP 서버 주소" value={new URL('/mcp', oauth.issuer).href} action="주소 복사" copied="MCP 주소를 복사했습니다." />
          </>
        ) : (
          <p>결과를 저장하려면 이 서버에 Muse 연결 설정이 필요합니다.</p>
        ))}
    </div>
  );
}

function Pending({ record, oauth }: { record: MockInterview; oauth: McpOAuthStatus | null }) {
  const profile = useContext(AgentProfile);
  const preview = useRef<HTMLDetailsElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const prompt = [
    workspaceCheck(profile),
    '수정 권한이 없으면 먼저 알려 줘. get_mock_interview에 id "' + record.id + '"를 넣어 요청과 평가 기준을 확인해 줘. 이미 완료한 기록이면 결과만 보여 줘.',
    '면접관이 되어 연결된 공고와 이력서, 내 경력을 참고해 ' +
      record.kind +
      ' 면접을 진행해 줘. 한 번에 하나씩 질문하고 내 답변을 기다려 줘. 꼬리 질문을 포함해 총 ' +
      record.questionCount +
      '개야.',
    '끝나면 실제 질문과 내 답변, 문항별 점수와 근거, 다음에 바꿀 점을 정리해 줘. 내가 저장을 승인한 뒤에만 save_mock_interview로 이 면접에 저장하고 저장 결과를 알려 줘.',
  ].join('\n');
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      toast('요청을 복사했습니다. Muse에 붙여 넣으세요.');
    } catch {
      if (preview.current) preview.current.open = true;
      text.current?.focus();
      text.current?.select();
      toast('선택한 요청을 직접 복사해 주세요.');
    }
  }
  return (
    <section className="dym-interview-pending">
      <div className="hk-stack">
        <h2>Muse에서 대화하기</h2>
        <Connection oauth={oauth} />
        <p>요청을 복사해 Muse에 붙여 넣으면 첫 질문을 받습니다.</p>
        <div className="hk-cluster">
          <button className="hk-btn hk-btn--primary" type="button" onClick={() => void copy()}>
            <Icon name="copy" small />
            요청 복사
          </button>
          <a className="hk-btn" href={museUrl} target="_blank" rel="noopener noreferrer">
            Muse 열기 <Icon name="external" small />
          </a>
        </div>
        <details className="dym-interview-prompt" ref={preview}>
          <summary>요청 내용 보기</summary>
          <textarea ref={text} aria-label="Muse에 붙여 넣을 요청" className="hk-textarea" value={prompt} readOnly rows={6} spellCheck={false} />
        </details>
        <p className="hk-help">면접을 마치고 Muse에서 저장을 승인한 뒤 돌아오면 결과를 확인할 수 있습니다.</p>
      </div>
      <aside>
        <h2>평가 기준</h2>
        <p>각 25점 · 문항당 100점</p>
        <dl>
          {interviewCriteria.map(({ key, label, guide }) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{guide}</dd>
            </div>
          ))}
        </dl>
      </aside>
    </section>
  );
}

function History({ items }: { items: MockInterviewSummary[] }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const q = query.trim().toLocaleLowerCase();
  const visible = items.filter(
    (r) => (filter === 'all' || r.status === filter) && [r.company, r.title, r.focus, r.kind].join(' ').toLocaleLowerCase().includes(q),
  );
  return (
    <section className="dym-interview-history" aria-label="모의면접 기록">
      <div className="dym-interview-filters">
        <input
          type="search"
          className="hk-input"
          aria-label="면접 기록 검색"
          placeholder="회사, 직무, 연습 내용 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="hk-select">
          <select aria-label="면접 상태" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">전체 {items.length}건</option>
            <option value="pending">결과 대기</option>
            <option value="completed">평가 완료</option>
          </select>
        </div>
      </div>
      {visible.length === 0 ? (
        <p role="status">조건에 맞는 면접이 없습니다.</p>
      ) : (
        <ul>
          {visible.map((r) => (
            <li key={r.id}>
              <a href={href('interviews', r.id)}>
                <div>
                  <strong>{title(r)}</strong>
                  {(r.company || r.title) && r.focus && <p>{r.focus}</p>}
                  <small>{metadata(r)}</small>
                </div>
                {r.status === 'completed' ? <strong className="dym-interview-total">{r.score}점</strong> : <span>결과 대기</span>}
                <Icon name="chevron-right" small />
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Interviews({ route }: { route: Route }) {
  const profile = useContext(AgentProfile);
  const dialogs = useDialogs();
  const creating = route.sub === 'new';
  const id = creating ? null : route.sub;
  const [initial, setInitial] = useState<Partial<NewMockInterview> | null>(creating ? { jobId: route.jobId, applicationId: route.applicationId } : null);
  const [items, setItems] = useState<MockInterviewSummary[]>();
  const [detail, setDetail] = useState<MockInterview>();
  const [oauth, setOauth] = useState<McpOAuthStatus | null>(null);
  const [version, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const endpoint = id ? path + '/' + encodeURIComponent(id) : path;
  useEffect(() => {
    window.scrollTo(0, 0);
    const update = () => refresh((v) => v + 1);
    window.addEventListener('focus', update);
    return () => window.removeEventListener('focus', update);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Muse 탭에서 돌아오거나 새로고침할 때도 다시 읽는다.
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const options = { signal, headers: { 'X-Dym-Profile': profile.id } };
    setBusy(true);
    setError('');
    void api
      .mcpOAuth(profile.id, signal)
      .then((value) => {
        if (!signal.aborted) setOauth(value);
      })
      .catch(() => {
        if (!signal.aborted) setOauth(null);
      });
    void (async () => {
      try {
        if (id) {
          const result = await request<MockInterview>(endpoint, options);
          if (!signal.aborted) setDetail(result);
        } else {
          const list = await request<MockInterviewSummary[]>(endpoint, options);
          if (!signal.aborted) setItems(list);
        }
      } catch (err) {
        if (!signal.aborted) {
          setError(errorMessage(err));
          setItems(undefined);
          setDetail(undefined);
        }
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    })();
    return () => controller.abort();
  }, [endpoint, id, profile.id, version]);
  async function remove() {
    if (!detail || deleting) return;
    const yes = await dialogs.confirm({
      title: '모의면접 기록을 삭제할까요?',
      body: '이 면접의 요청과 답변, 점수를 모두 삭제합니다. 되돌릴 수 없습니다.',
      action: '면접 기록 삭제',
      danger: true,
    });
    if (!yes) return;
    setDeleting(true);
    try {
      await request<void>(endpoint + '?status=' + detail.status, { method: 'DELETE', headers: { 'X-Dym-Profile': profile.id } });
      toast('면접 기록을 삭제했습니다.');
      go('interviews', null, { replace: true });
    } catch (e) {
      setError(errorMessage(e));
      setDeleting(false);
    }
  }
  const back = () => {
    if (creating) go('interviews', null, { replace: true });
    else setInitial(null);
  };
  const empty = items?.length === 0;
  const start = (
    <button className="hk-btn hk-btn--primary" type="button" onClick={() => setInitial({})}>
      <Icon name="plus" small />새 모의면접
    </button>
  );
  return (
    <main id="main" className="dym-page dym-interviews">
      {id && (
        <a className="dym-interview-back" href={href('interviews')}>
          <Icon name="chevron-left" small />
          모의면접 목록
        </a>
      )}
      <div className="dym-head dym-interview-head">
        <h1>{detail ? title(detail) : '모의면접'}</h1>
        <div className="hk-cluster">
          <button className="hk-btn hk-btn--ghost" type="button" aria-busy={busy} onClick={() => refresh((v) => v + 1)}>
            <Icon name="refresh" small />
            새로고침
          </button>
          {!id && items && !empty && start}
          {detail?.status === 'completed' && (
            <button type="button" className="hk-btn hk-btn--primary" onClick={() => setInitial(detail)}>
              다시 연습하기
            </button>
          )}
        </div>
      </div>
      {error && <ErrorBanner message={error} />}
      {busy && !detail && !items && <p role="status">면접 기록을 불러오는 중입니다.</p>}
      {empty && (
        <section className="hk-empty hk-panel dym-interview-empty">
          <Icon name="message" />
          <h2 className="hk-empty__title">어떤 면접을 준비하시나요?</h2>
          <p className="hk-empty__desc">Muse와 연습한 답변과 질문별 평가를 모아 봅니다.</p>
          <div className="hk-empty__actions">{start}</div>
          <Connection oauth={oauth} />
        </section>
      )}
      {items && !empty && <History items={items} />}
      {detail && (
        <>
          <div className="dym-interview-meta">
            <p>
              {metadata(detail)} · {detail.status === 'pending' ? '결과 대기' : '평가 완료'}
            </p>
            {(detail.company || detail.title) && detail.focus && <p>{detail.focus}</p>}
          </div>
          {detail.status === 'completed' ? <InterviewReport record={detail} /> : <Pending record={detail} oauth={oauth} />}
          <div className="hk-cluster dym-interview-footer">
            {detail.jobId && <a href={href('jobs', detail.jobId)}>공고 보기</a>}
            {detail.applicationId && <a href={href('tracker', detail.applicationId)}>지원 기록 보기</a>}
            <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" disabled={deleting} onClick={() => void remove()}>
              <Icon name="trash" small />
              면접 기록 삭제
            </button>
          </div>
        </>
      )}
      {initial && <InterviewForm initial={initial} replace={creating} close={back} />}
    </main>
  );
}
