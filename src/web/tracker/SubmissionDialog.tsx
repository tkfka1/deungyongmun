import { useState } from 'react';
import { errorMessage, jobsApi, type ApplicationDetail, type ApplicationVersion } from '../jobs/api';
import { FormDialog } from '../ui/FormDialog';
import { toast } from '../ui/hk';

interface Props {
  app: ApplicationDetail;
  entry: ApplicationVersion;
  onSaved: (app: ApplicationDetail) => void;
  onClose: () => void;
}

function initialDate(app: ApplicationDetail) {
  if (app.appliedAt) return app.appliedAt;
  if (app.status !== '지원 예정') return '';
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function SubmissionDialog({ app, entry, onSaved, onClose }: Props) {
  const clearing = entry.version === app.submittedVersion;
  const [appliedAt, setAppliedAt] = useState(() => initialDate(app));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError('');
    try {
      const next = await jobsApi.setSubmission(app, clearing ? null : entry.version, clearing ? undefined : appliedAt || null);
      onSaved(next);
      toast(clearing ? '제출본 표시를 해제했습니다.' : '제출본을 기록했습니다.');
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      open
      title={clearing ? '제출본 표시를 해제할까요?' : '제출본 기록'}
      submitLabel={clearing ? '표시 해제' : '기록 저장'}
      onClose={onClose}
      onSubmit={() => void save()}
      busy={busy}
      error={error}
    >
      <p className="dym-submission">
        {app.company} · {app.title}
        <br />
        <strong>
          v{entry.version} · {entry.title}
        </strong>
      </p>
      {clearing ? (
        <p>제출본 표시만 해제합니다. 지원 단계와 지원일, 모든 이력서 버전은 그대로 남습니다.</p>
      ) : (
        <>
          <p>
            {app.submittedVersion
              ? `기존 제출본(v${app.submittedVersion}) 대신 이 이력서를 제출본으로 기록합니다.`
              : '이 이력서를 회사에 제출한 버전으로 기록합니다.'}{' '}
            회사로 전송되지는 않습니다.
          </p>
          <label className="hk-field">
            <span className="hk-label">
              지원일 <span className="hk-label__optional">(선택)</span>
            </span>
            <input className="hk-input" type="date" value={appliedAt} onChange={(e) => setAppliedAt(e.target.value)} />
          </label>
          {app.status === '지원 예정' && <p className="hk-help">저장하면 지원 단계가 ‘서류 제출’로 바뀝니다.</p>}
        </>
      )}
    </FormDialog>
  );
}
