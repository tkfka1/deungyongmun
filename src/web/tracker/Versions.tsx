import { useEffect, useState } from 'react';
import { jobResume } from '../../shared/job';
import { api, type ResumeSummary } from '../api';
import { ResumePreview } from '../jobs/JobResume';
import { errorMessage, jobsApi, type ApplicationDetail, type ApplicationVersion } from '../jobs/api';
import { profileApi } from '../profile/profileApi';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { toast } from '../ui/hk';
import { href } from '../ui/route';
import { Comparison } from './Comparison';
import { SubmissionDialog } from './SubmissionDialog';

interface Props {
  app: ApplicationDetail;
  onSaved: (app: ApplicationDetail) => void;
}

function AddVersion({ app, onSaved, onClose }: Props & { onClose: () => void }) {
  const [choices, setChoices] = useState<ResumeSummary[]>();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.all([api.resumes(), profileApi.documentTypes()])
      .then(([docs, types]) => {
        if (live) setChoices(docs.filter((doc) => !app.linkedResumeIds.includes(doc.id) && jobResume([doc], null, types[0])));
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [app.linkedResumeIds]);
  async function save() {
    if (!selected) return setError('이력서를 선택해 주세요.');
    setBusy(true);
    try {
      const next = await jobsApi.saveVersion(app.id, selected);
      onSaved(next);
      toast(`v${next.versions.length}로 보관했습니다.`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <FormDialog
      open
      title="보관함에서 이력서 추가"
      submitLabel={choices?.length ? '이력서 추가' : '닫기'}
      onClose={onClose}
      busy={busy}
      onSubmit={() => (choices?.length ? void save() : onClose())}
      error={error}
    >
      {choices?.length ? (
        <>
          <label className="hk-field">
            <span className="hk-label">이력서</span>
            <span className="hk-select">
              <select
                required
                value={selected}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setError('');
                }}
              >
                <option value="">이력서 선택</option>
                {choices.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title} · {r.updatedAt.slice(0, 10)}
                  </option>
                ))}
              </select>
            </span>
          </label>
          <p className="hk-help">
            제출용 PDF가 있으면 해당 파일을 보관합니다. PDF가 없거나 이미 보관한 파일이면 편집본을 사용합니다. 이후 변경 사항은 직접 추가해 주세요.
          </p>
        </>
      ) : choices ? (
        <p>
          추가할 이력서가 없습니다. <a href={href('resume', 'list')}>이력서 보관함</a>에서 새 이력서를 작성하세요.
        </p>
      ) : (
        !error && <p role="status">이력서를 불러오고 있습니다.</p>
      )}
    </FormDialog>
  );
}

const date = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

function VersionPaper({
  app,
  entry,
  showPdf,
  onSubmission,
}: {
  app: ApplicationDetail;
  entry: ApplicationVersion;
  showPdf: boolean;
  onSubmission: () => void;
}) {
  const submitted = app.submittedVersion === entry.version;
  const path = `/api/jobs/applications/${encodeURIComponent(app.id)}/versions/${entry.version}`;
  const editable = app.linkedResumeIds.includes(entry.resumeId) && app.versions.findLast((v) => v.resumeId === entry.resumeId) === entry;
  return (
    <section className="dym-job-resume" aria-label={`이력서 v${entry.version}`}>
      <div className="dym-job-resume__row">
        <div>
          <h3>
            v{entry.version} · {entry.title}
          </h3>
          <p className="hk-text-muted hk-text-ui">
            {submitted ? '제출본' : entry.hasSubmissionPdf ? '첨부 PDF' : '편집본'} ·{' '}
            <time dateTime={entry.createdAt}>{date.format(new Date(entry.createdAt))}</time>
          </p>
        </div>
        <div className="hk-cluster">
          {editable && (
            <a className="hk-btn hk-btn--sm" href={href('resume', `edit/${entry.resumeId}`, app.jobId, app.id)}>
              <Icon name="pencil" small />
              이력서 편집
            </a>
          )}
          <a className="hk-btn hk-btn--sm" href={`${path}/pdf`} download={`resume-v${entry.version}.pdf`}>
            <Icon name="download" small />
            PDF 받기
          </a>
          <button className="hk-btn hk-btn--sm" type="button" onClick={onSubmission}>
            {submitted ? '제출본 표시 해제' : '제출본으로 표시'}
          </button>
        </div>
      </div>
      <ResumePreview
        key={showPdf ? `${path}/pdf` : path}
        path={path}
        pdfPath={showPdf ? `${path}/pdf` : undefined}
        fallbackToEditor={showPdf && !submitted && !entry.hasSubmissionPdf}
      />
    </section>
  );
}

export function Versions({ app, onSaved }: Props) {
  const [number, setNumber] = useState<number>();
  const [submission, setSubmission] = useState<ApplicationVersion | null>(null);
  const [adding, setAdding] = useState(false);
  const { versions } = app;
  const current = versions.find((v) => v.version === number) ?? versions.at(-1);
  return (
    <section className="dym-versions" aria-label="이력서 버전">
      <div className="dym-head">
        <h2>이력서 버전</h2>
        <button className="hk-btn hk-btn--sm" type="button" onClick={() => setAdding(true)}>
          <Icon name="plus" small /> 보관함에서 추가
        </button>
      </div>
      {current ? (
        <>
          <Comparison
            key={versions.length}
            versions={versions}
            current={current}
            submittedVersion={app.submittedVersion}
            renderPaper={(entry, showPdf) => <VersionPaper app={app} entry={entry} showPdf={showPdf} onSubmission={() => setSubmission(entry)} />}
          >
            <div className="hk-cluster" role="group" aria-label="버전 선택">
              {versions.map((v) => (
                <button
                  key={v.version}
                  type="button"
                  className="hk-btn hk-btn--sm"
                  aria-pressed={v === current}
                  aria-description={v.version === app.submittedVersion ? '제출본' : undefined}
                  title={v.title}
                  onClick={() => setNumber(v.version)}
                >
                  {v.version === app.submittedVersion && <Icon name="check" small />}v{v.version}
                </button>
              ))}
            </div>
          </Comparison>
          {!!app.linkedResumeIds.length && (
            <p className="hk-text-muted hk-text-ui">공고에 연결된 이력서를 수정해 저장하면 새 버전이 추가됩니다. 이전 버전은 그대로 남습니다.</p>
          )}
        </>
      ) : (
        <div className="hk-empty hk-panel">
          <Icon name="file" />
          <h3 className="hk-empty__title">아직 보관한 이력서가 없습니다</h3>
          <p className="hk-empty__desc">
            {app.jobId ? '공고에 이력서를 연결하면 첫 버전이 자동으로 저장됩니다.' : '보관함에서 당시 사용한 이력서를 선택해 추가하세요.'}
          </p>
          {app.jobId && (
            <div className="hk-empty__actions">
              <a className="hk-btn" href={href('jobs', app.jobId)}>
                공고에서 이력서 준비
              </a>
            </div>
          )}
        </div>
      )}
      {submission && (
        <SubmissionDialog
          app={app}
          entry={submission}
          onClose={() => setSubmission(null)}
          onSaved={(next) => {
            setSubmission(null);
            onSaved(next);
          }}
        />
      )}
      {adding && (
        <AddVersion
          app={app}
          onClose={() => setAdding(false)}
          onSaved={(next) => {
            setNumber(undefined);
            setAdding(false);
            onSaved(next);
          }}
        />
      )}
    </section>
  );
}
