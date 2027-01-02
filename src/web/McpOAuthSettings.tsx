import { useEffect, useState } from 'react';
import { MUSE_REQUEST } from '../shared/integrations.js';
import { api, type McpOAuthGrant, type McpOAuthStatus } from './api';
import type { Profile } from './profilesApi';
import { findJobsTask, scheduledReviewTask } from './jobs/muse';
import { interviewTask, workspaceCheck } from './muse';
import { CopyField } from './ui/CopyField';
import { useDialogs } from './ui/dialogs';
import { toast } from './ui/hk';

const date = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' });
const dateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

const requests = [
  { label: '연결 확인', text: '등용문 커넥터의 get_workspace로 연결된 프로필 이름과 내 권한을 확인해 줘. 내용을 변경하지 마.' },
  { label: '경력 인터뷰', text: interviewTask() },
  {
    label: '모의면접',
    write: true,
    text: 'list_mock_interviews에서 대기 중인 면접을 찾아 내가 고른 면접을 get_mock_interview로 열어 줘. 한 번에 한 질문씩 묻고 내 답을 기다려 줘. 끝나면 답변과 평가를 보여 주고 내가 승인한 뒤에만 save_mock_interview로 저장해 줘.',
  },
  {
    label: '공고 검색',
    text: findJobsTask,
  },
  {
    label: '공고 등록',
    write: true,
    text: '내가 보낸 채용 공고에서 회사, 직무, 주요 업무와 지원 요건을 정리해 줘. 본문이 없으면 나에게 요청해 줘. 중복을 확인하고 내가 승인하면 register_job으로 등록해 줘. 내가 승인한 공고 캡처도 전송할 수 있으면 save_job_cover로 첨부해 줘.',
  },
  {
    label: '공고 분석',
    write: true,
    text: 'analyze_job으로 선택한 공고를 읽고 필수 요건, 우대 조건, 업무를 구분해 줘. 내 포트폴리오와 비교해서 보여 주고 내가 승인하면 save_job_analysis로 분류를 저장해 줘.',
  },
  {
    label: '맞춤 이력서',
    write: true,
    text: '선택한 공고와 포트폴리오를 읽고 get_resume_format의 양식에 맞춰 이력서를 써 줘. 확인된 경력만 쓰고 내가 승인하면 save_resume으로 공고에 새 초안을 저장해 줘.',
  },
  {
    label: '포트폴리오',
    write: true,
    text: '내가 보낸 프로젝트를 get_career의 기록과 대조해 줘. 기간, 역할, 사용 기술, 성과를 정리해 보여 주고 내가 확인하면 save_portfolio_item으로 중복 없이 반영해 줘.',
  },
  {
    label: '경력 메모',
    write: true,
    text: '내가 보낸 메모에서 경력, 기술, 프로젝트와 그 관계를 정리해 보여 줘. 내가 승인하면 add_career_memo로 원문과 함께 추가해 줘.',
  },
  {
    label: '이력서 메모',
    write: true,
    text: 'list_resume_notes로 내가 선택한 이력서의 기존 메모를 확인해 줘. 내가 보낸 내용을 해당 항목의 메모에 반영해 보여 주고 승인하면 save_resume_note로 저장해 줘.',
  },
  { label: '정기 공고 검토', text: scheduledReviewTask },
  { label: '정기 알림 확인', text: MUSE_REQUEST },
];

function MuseRequests({ profile }: { profile: Profile }) {
  const [selected, setSelected] = useState(0);
  const request = requests[selected]!;
  return (
    <div className="hk-stack dym-connection-guide">
      <h4 className="hk-label">Muse 요청 예시</h4>
      <div className="hk-select">
        <select aria-label="Muse에서 할 일" value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
          {requests.map(({ label }, index) => (
            <option key={label} value={index}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <CopyField
        key={selected}
        label="Muse에 붙여 넣을 문장"
        value={`${workspaceCheck(profile)} ${request.write ? '수정 권한도 확인해 줘. ' : ''}${request.text}`}
        action="요청 복사"
        copied="요청을 복사했습니다. Muse에 붙여 넣으세요."
        multiline
      />
      {request.write && <p className="hk-help">저장하려면 수정 권한이 필요합니다. 읽기 전용으로 승인했다면 연결을 해제한 뒤 권한을 선택해 다시 연결하세요.</p>}
    </div>
  );
}

export function McpOAuthSettings({ profile, muse }: { profile: Profile; muse: boolean }) {
  const dialogs = useDialogs();
  const [status, setStatus] = useState<McpOAuthStatus>();
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState('');

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt reloads the OAuth status and grants on demand.
  useEffect(() => {
    let active = true;
    void api.mcpOAuth(profile.id).then(
      (result) => {
        if (!active) return;
        setStatus(result);
        setLoading(false);
      },
      (err: Error) => {
        if (!active) return;
        setError(err.message);
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, profile.id]);

  function reload() {
    setError('');
    setLoading(true);
    setAttempt((current) => current + 1);
  }

  async function revoke(grant: McpOAuthGrant) {
    if (pending || loading) return;
    setPending(grant.id);
    setError('');
    try {
      const confirmed = await dialogs.confirm({
        title: 'OAuth 연결을 해제할까요?',
        body: `「${grant.name}」의 이 프로필 접근과 연결된 MCP 이벤트 구독이 종료됩니다.`,
        action: '연결 해제',
        danger: true,
      });
      if (!confirmed) return;
      await api.revokeMcpOAuth(profile.id, grant.id);
      setStatus((current) => current && { ...current, grants: current.grants.filter(({ id }) => id !== grant.id) });
      toast('OAuth 연결을 해제했습니다.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(undefined);
    }
  }

  return (
    <section className="hk-stack" aria-labelledby="s-mcp-oauth" aria-busy={loading}>
      <h4 className="hk-label" id="s-mcp-oauth">
        {muse ? 'Muse 맞춤 커넥터 설정' : 'OAuth 연결 설정'}
      </h4>
      {status?.mcpUrl ? (
        <>
          <CopyField label="OAuth 서버 주소" value={status.mcpUrl} action="주소 복사" copied="OAuth 서버 주소를 복사했습니다." />
          <ol className="hk-text-ui dym-connection-steps">
            <li>
              {muse
                ? 'Muse에서 맞춤 커넥터를 추가하고 이 프로필 전용 주소를 붙여 넣습니다.'
                : '앱의 MCP 설정에 위 주소를 등록합니다. OpenAI dots에서는 ChatGPT 맞춤 MCP 앱을 사용합니다.'}
            </li>
            <li>OAuth 인증을 선택하고 등용문 승인 화면에서 프로필이 「{profile.name}」인지 확인합니다.</li>
            <li>
              기본 권한은 읽기 전용입니다. 공고·분석·문서·포트폴리오·모의면접 결과 저장, 메모 조회·편집과 웹훅 관리가 필요하면 수정 권한을 선택한 뒤 승인합니다.
            </li>
          </ol>
        </>
      ) : (
        status && (
          <p className="hk-text-ui">
            OAuth 서버 주소가 설정되지 않았습니다. 서버의 <code>DYM_MCP_ORIGIN</code>에 경로를 제외한 HTTPS 주소를 설정한 뒤 다시 시작하세요.
          </p>
        )
      )}
      <p className="hk-text-ui hk-text-muted">
        {muse ? 'Muse 서버' : '연결할 앱'}에서 등용문의 HTTPS 주소에 접근할 수 있어야 합니다. 내부망 전용 주소라면 연결이 제한될 수 있습니다.
      </p>
      {status?.mcpUrl && (
        <div className="hk-stack dym-connection-guide">
          <h4 className="hk-label">이 프로필의 OAuth 연결</h4>
          {status.grants.length > 0 ? (
            <ul className="hk-list" aria-label="승인된 OAuth 연결">
              {status.grants.map((grant) => (
                <li className="hk-list__item" key={grant.id}>
                  <div className="hk-list__main">
                    <span className="hk-list__title dym-connection-wrap">{grant.name}</span>
                    {grant.host && grant.host !== grant.name && <span className="hk-list__meta">{grant.host}</span>}
                    <span className="hk-list__meta">
                      {grant.profileAddress ? '프로필 전용 주소' : '기존 공통 주소'} · {grant.write ? '읽기 및 수정' : '읽기 전용'} · 승인일{' '}
                      <time dateTime={grant.createdAt}>{date.format(new Date(grant.createdAt))}</time>
                      {grant.lastPoll && (
                        <>
                          {' · 정기 확인 '}
                          <time dateTime={grant.lastPoll}>{dateTime.format(new Date(grant.lastPoll))}</time>
                        </>
                      )}
                    </span>
                  </div>
                  <button
                    className="hk-btn hk-btn--sm hk-btn--ghost"
                    type="button"
                    aria-label={`${grant.name} OAuth 연결 해제`}
                    disabled={Boolean(pending) || loading}
                    onClick={() => void revoke(grant)}
                  >
                    연결 해제
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hk-text-ui hk-text-muted">이 프로필에 승인된 OAuth 연결이 없습니다.</p>
          )}
        </div>
      )}
      {loading && !status && <span className="hk-skeleton dym-w-70" aria-hidden="true" />}
      {error && (
        <p role="alert" className="hk-text-ui hk-text-danger">
          {error}
        </p>
      )}
      <div>
        <button className="hk-btn hk-btn--sm" type="button" disabled={Boolean(pending) || loading} onClick={reload}>
          OAuth 연결 새로고침
        </button>
      </div>
      {muse && <MuseRequests profile={profile} />}
    </section>
  );
}
