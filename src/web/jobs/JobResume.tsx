import { useEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'unpdf/pdfjs';
import { jobResume } from '../../shared/job';
import type { Resume } from '../../shared/resume';
import { request, type ResumeDetails } from '../api';
import { Icon } from '../ui/Icon';
import { AgentRequest } from '../AgentRequest';
import { agentMode } from '../agentMode';
import type { JobDetail } from './api';
import './jobResume.css';

interface Props {
  job: JobDetail;
  resumeId?: string | null;
  busy: boolean;
  onCreate: () => void;
  onOpen: (id: string) => void;
  onDocuments?: () => void;
}

function Loading() {
  return (
    <p className="dym-job-resume__loading" role="status">
      이력서를 불러오고 있습니다.
    </p>
  );
}

// 제출 파일과 편집본은 다를 수 있다. 첨부된 PDF가 있으면 해당 파일만 열고 현재 쪽만 그린다.
function PdfPage({ pdf, page, reading, onToggle }: { pdf: PDFDocumentProxy; page: number; reading: boolean; onToggle: () => void }) {
  const [image, setImage] = useState('');
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      const { renderPageAsImage, extractText } = await import('unpdf');
      if (!active) return;
      const [picture, content] = await Promise.allSettled([
        renderPageAsImage(pdf, page, { width: 1440, toDataURL: true, maxCanvasPixels: 8_000_000 }),
        extractText(pdf, { pages: [page], mergePages: true }),
      ]);
      if (!active) return;
      if (picture.status === 'fulfilled') setImage(picture.value);
      else setFailed(true);
      if (content.status === 'fulfilled') setText(content.value.text.trim());
    }
    void load().catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [pdf, page]);

  if (!image && !failed) return <Loading />;
  if (!image && !text) return <p role="alert">이 페이지를 표시할 수 없습니다. PDF를 내려받아 확인하세요.</p>;
  return (
    <>
      {image && text && (
        <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" onClick={onToggle}>
          {reading ? 'PDF 보기' : '텍스트로 읽기'}
        </button>
      )}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 키보드로 PDF를 스크롤할 수 있어야 한다. */}
      <div key={String(reading)} className="dym-job-resume__page" tabIndex={0} role="region" aria-label={`제출용 PDF ${page}쪽`}>
        {!reading && image ? (
          <>
            <img src={image} alt={`제출용 이력서 ${page}쪽`} />
            <span className="hk-visually-hidden">{text}</span>
          </>
        ) : (
          <p className="dym-job-resume__text">{text}</p>
        )}
      </div>
    </>
  );
}

export function ResumePreview({ path, pdfPath, fallbackToEditor }: { path: string; pdfPath?: string; fallbackToEditor?: boolean }) {
  const [data, setData] = useState<Resume>();
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [error, setError] = useState(false);
  const [page, setPage] = useState(1);
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (error) return;
    const ctrl = new AbortController();
    const { signal } = ctrl;
    let file: PDFDocumentProxy | undefined;
    async function load() {
      if (!pdfPath) {
        const record = await request<ResumeDetails>(path, { signal });
        if (!signal.aborted) setData(record.data);
        return;
      }
      const response = await fetch(pdfPath, { signal });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('application/pdf')) throw new Error();
      const bytes = new Uint8Array(await response.arrayBuffer());
      const { getDocumentProxy } = await import('unpdf');
      if (signal.aborted) return;
      file = await getDocumentProxy(bytes, { useWorkerFetch: false, disableAutoFetch: true, useWasm: false, maxImageSize: 16_000_000, verbosity: 0 });
      if (signal.aborted) await file.loadingTask.destroy();
      else setPdf(file);
    }
    void load().catch(() => {
      if (!signal.aborted) setError(true);
    });
    return () => {
      ctrl.abort();
      void file?.loadingTask.destroy().catch(() => {});
    };
  }, [path, pdfPath, error]);

  if (error && fallbackToEditor)
    return (
      <div>
        <p role="status">PDF를 열 수 없어 편집본을 표시합니다.</p>
        <ResumePreview path={path} />
      </div>
    );
  if (error)
    return (
      <div className="hk-cluster">
        <span role="alert">이력서를 미리 볼 수 없습니다.</span>
        <button className="hk-btn hk-btn--sm" type="button" onClick={() => setError(false)}>
          다시 시도
        </button>
      </div>
    );
  if (data) {
    const { basics, sections } = data;
    return (
      // biome-ignore lint/a11y/noNoninteractiveTabindex: 키보드로 편집본을 스크롤할 수 있어야 한다.
      <div className="dym-job-resume__page" tabIndex={0} role="region" aria-label="편집본 미리보기">
        <div className="dym-job-resume__text">
          <strong className="dym-job-resume__name">{basics.name}</strong>
          <p>{basics.headline}</p>
          <p className="dym-job-resume__contact">
            {[...new Set([basics.email, basics.phone, ...basics.links].filter(Boolean))].map((value) => (
              <span key={value}>{value}</span>
            ))}
          </p>
          {!sections.some((s) => s.entries.length) && <p>아직 작성한 항목이 없습니다.</p>}
          {sections
            .filter((s) => s.entries.length)
            .map((s) => (
              <div key={s.id}>
                <h4>{s.title}</h4>
                {s.entries.map((entry) => (
                  <div key={entry.id} className="dym-job-resume__entry">
                    <strong>{[entry.title, entry.subtitle, entry.period].filter(Boolean).join(' · ')}</strong>
                    {entry.text && <p>{entry.text.text}</p>}
                    {entry.bullets.length > 0 && (
                      <ul>
                        {entry.bullets.map((b) => (
                          <li key={b.id}>{b.text}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            ))}
        </div>
      </div>
    );
  }
  if (!pdf) return <Loading />;
  return (
    <div className="dym-job-resume__pdf">
      <div className="dym-job-resume__paging">
        {pdf.numPages > 1 && (
          <button className="hk-btn hk-btn--sm hk-btn--icon" type="button" disabled={page === 1} aria-label="이전 쪽" onClick={() => setPage(page - 1)}>
            <Icon name="chevron-left" small />
          </button>
        )}
        <span aria-live="polite">
          {page} / {pdf.numPages}쪽
        </span>
        {pdf.numPages > 1 && (
          <button
            className="hk-btn hk-btn--sm hk-btn--icon"
            type="button"
            disabled={page === pdf.numPages}
            aria-label="다음 쪽"
            onClick={() => setPage(page + 1)}
          >
            <Icon name="chevron-right" small />
          </button>
        )}
      </div>
      <PdfPage key={page} pdf={pdf} page={page} reading={reading} onToggle={() => setReading(!reading)} />
    </div>
  );
}

export function JobResume({ job, busy, resumeId, onCreate, onOpen, onDocuments }: Props) {
  const resume = jobResume(job.documents, job.tailoredResumeId ?? resumeId ?? null);
  const path = resume && `/api/resumes/${encodeURIComponent(resume.id)}`;
  return (
    <section className="dym-job-resume dym-job-detail__full" aria-label="맞춤 이력서">
      <div className="dym-job-resume__header">
        <h3 title={resume && (resume.hasSubmissionPdf ? '제출용 PDF' : `편집본 · ${new Date(resume.updatedAt).toLocaleDateString('ko-KR')}`)}>
          {resume?.title || '맞춤 이력서'}
        </h3>
        {onDocuments && (
          <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" onClick={onDocuments}>
            지원 서류
            {job.documents.length > 0 && <span>{job.documents.length}개</span>}
            <span className="hk-visually-hidden">보기</span>
            <Icon name="chevron-down" small />
          </button>
        )}
      </div>
      <div className="hk-cluster dym-detail-resume-actions">
        {resume && path ? (
          <>
            <button type="button" className="hk-btn hk-btn--sm hk-btn--primary" aria-label="이력서 다듬기" disabled={busy} onClick={() => onOpen(resume.id)}>
              <Icon name="pencil" small />
              다듬기
            </button>
            <a className="hk-btn hk-btn--sm" href={`${path}/${resume.hasSubmissionPdf ? 'submission-pdf' : 'pdf'}`} download>
              <Icon name="download" small />
              {resume.hasSubmissionPdf ? '제출용 PDF 받기' : 'PDF 받기'}
            </a>
          </>
        ) : (
          <button type="button" className="hk-btn hk-btn--sm hk-btn--primary" disabled={busy} onClick={onCreate}>
            <Icon name="plus" small />
            맞춤 이력서 만들기
          </button>
        )}
        {agentMode && (
          <AgentRequest
            label="Muse로 작성"
            task={`get_job으로 공고 ID ${job.id}를 읽고 get_career로 확인한 경험 중 요건과 관련 있는 내용을 골라 줘. get_resume_format에 맞춰 이력서를 작성하고 빠진 근거는 질문해 줘. 내가 승인하면 save_resume에 jobId ${job.id}를 넣어 새 맞춤 이력서로 저장해 줘. 기존 문서는 유지해 줘.`}
          />
        )}
      </div>
      {resume && path && (
        <ResumePreview
          key={JSON.stringify([resume.id, resume.updatedAt, resume.hasSubmissionPdf])}
          path={path}
          pdfPath={resume.hasSubmissionPdf ? `${path}/submission-pdf` : undefined}
        />
      )}
    </section>
  );
}
