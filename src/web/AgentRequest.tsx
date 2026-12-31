import { createContext, useContext, useRef, useState, type FormEvent } from 'react';
import { museUrl, workspaceCheck } from './muse';
import type { Profile } from './profilesApi';
import { FormDialog } from './ui/FormDialog';
import { toast } from './ui/hk';
import { href } from './ui/route';
import type { Workspace } from './workspace';

export const AgentProfile = createContext<Pick<Profile, 'id' | 'name'>>({ id: '', name: '' });

export function analysisTask(ids: string[]) {
  return `공고 ID ${ids.join(', ')} 각각에 대해 analyze_job으로 원문과 일치율을 확인해 줘. 필수 요건, 우대 사항, 담당 업무를 나누고 내 기록에서 근거가 부족한 부분을 알려 줘. 확인 후 save_job_analysis에 같은 jobId, revision과 행별 분류를 저장해 줘.`;
}

export function AgentDialog({ title, task, close }: { title: string; task: string; close: () => void }) {
  const profile = useContext(AgentProfile);
  const input = useRef<HTMLTextAreaElement>(null);
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState(false);
  const prompt = `${workspaceCheck(profile)} 변경 전에는 내 승인을 받아 줘.\n\n${task}`;
  async function copy(event: FormEvent<HTMLFormElement>) {
    event.stopPropagation();
    const field = input.current;
    if (!field) return;
    try {
      await navigator.clipboard.writeText(field.value);
    } catch {
      field.focus();
      field.select();
      if (!document.execCommand('copy')) {
        setManual(true);
        return;
      }
    }
    setCopied(true);
    setManual(false);
    toast('요청을 복사했습니다. 연결한 에이전트에 붙여 넣으세요.');
  }
  return (
    <FormDialog open title={title} onClose={close} submitLabel={copied ? '복사됨' : '요청 복사'} onSubmit={(event) => void copy(event)}>
      <label className="hk-field">
        <span className="hk-label">에이전트에 보낼 요청</span>
        <textarea className="hk-textarea" ref={input} rows={8} defaultValue={prompt} onChange={() => setCopied(false)} spellCheck={false} />
      </label>
      {manual && <p role="status">선택된 문장을 직접 복사해 주세요.</p>}
      <div className="hk-cluster">
        <a className="hk-btn hk-btn--sm" href={museUrl} target="_blank" rel="noopener noreferrer">
          Muse 열기
        </a>
        <a href={href('settings')} onClick={close}>
          MCP 연결 설정
        </a>
      </div>
    </FormDialog>
  );
}

export function AgentRequest({ label, task }: { label: string; task: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="hk-btn hk-btn--sm" type="button" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && <AgentDialog title={label} task={task} close={() => setOpen(false)} />}
    </>
  );
}

export function ResumeAgent({ ws }: { ws: Workspace }) {
  const { record, job, checked } = ws;
  if (!record) return null;
  return (
    <aside className="hk-panel hk-stack dym-resume-agent" aria-label="에이전트와 문서 다듬기">
      <h2 className="hk-panel__title">문서 다듬기</h2>
      <p>{checked.length ? `체크한 문장 ${checked.length}개와 메모를 함께 검토합니다.` : '문서에서 고칠 문장을 누르면 아래에 메모를 남길 수 있습니다.'}</p>
      {checked.length > 0 && (
        <button
          className="hk-btn hk-btn--ghost hk-btn--sm"
          type="button"
          onClick={() => document.getElementById('notes-title')?.scrollIntoView({ block: 'center' })}
        >
          체크한 문장과 메모 보기
        </button>
      )}
      <div className="hk-cluster">
        <AgentRequest
          label="Muse에 수정 요청하기"
          task={`get_resume으로 문서 ID ${record.id}을 읽어 줘. ${job ? `get_job으로 공고 ID ${job.id}의 요건을 확인해 줘. ` : ''}${checked.length ? 'list_resume_notes에서 체크한 문장과 메모를 확인하고 그 부분만 수정해 줘.' : '문서에서 개선할 부분을 찾아 줘.'} get_career로 확인한 사실만 사용하고 바꿀 문장을 전후로 비교해 줘. 승인 후 get_resume_format에 맞게 ID와 기존 구성을 유지해서 save_resume으로 수정해 줘. 최신 expectedUpdatedAt을 확인하고 충돌하면 중단해 줘.`}
        />
        <button className="hk-btn hk-btn--sm hk-btn--ghost" type="button" onClick={() => void ws.selectResume(record.id)}>
          문서 다시 읽기
        </button>
      </div>
      <a className="hk-text-ui" href={href('settings')}>
        에이전트 연결 설정
      </a>
    </aside>
  );
}
