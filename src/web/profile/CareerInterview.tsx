import { agentMode } from '../agentMode';
import { useEffect, useRef, useState } from 'react';
import { CAREER_KINDS, type CareerItem } from '../../shared/career.js';
import { appendInterview, careerInterview, interviewLabels, type InterviewAnswers, type InterviewPrompts } from '../../shared/careerInterview.js';
import { FormDialog } from '../ui/FormDialog';

interface Props extends CareerItem {
  comment: string;
  onClose: () => void;
  onApply: (draft: { detail: string; comment: string }) => void;
}

function focusStep(title: HTMLParagraphElement | null) {
  title?.focus();
  title?.closest('.hk-dialog__body')?.scrollTo(0, 0);
}

export function CareerInterview(props: Props) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<InterviewAnswers>({});
  const { missing, questions, request } = careerInterview(props, answers);
  const [prompts, setPrompts] = useState<InterviewPrompts>({});
  const [mode, setMode] = useState<'local' | 'waiting' | 'ai' | 'fallback'>('local');
  const controller = useRef<AbortController | null>(null);
  const field = missing[step];
  const answered = missing.filter((key) => answers[key]?.trim());
  const draft = appendInterview(props.detail, props.comment, answers);
  const error =
    draft.detail.length > 8000
      ? '세부 내용이 8,000자를 넘습니다. 답변을 줄여 주세요.'
      : draft.comment.length > 4000
        ? '코멘트가 4,000자를 넘습니다. 근거 자료를 줄여 주세요.'
        : null;

  useEffect(() => () => controller.current?.abort(), []);

  async function customize() {
    controller.current = new AbortController();
    setMode('waiting');
    try {
      const response = await fetch('/api/career/interview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: controller.current.signal,
      });
      if (!response.ok) throw new Error();
      const { questions: result } = (await response.json()) as { questions: InterviewPrompts };
      if (!Object.keys(result).length) throw new Error();
      setPrompts(result);
      setMode('ai');
    } catch {
      setMode('fallback');
    }
  }

  function next() {
    if (field) setStep(step + 1);
    else if (!answered.length) props.onClose();
    else if (!error) props.onApply(draft);
  }

  const submitLabel = !field
    ? answered.length
      ? '편집창에 반영'
      : '편집창으로 돌아가기'
    : step === missing.length - 1
      ? '답변 검토'
      : answers[field]?.trim()
        ? '다음 질문'
        : '건너뛰기';

  return (
    <FormDialog open title="경력 인터뷰" onClose={props.onClose} submitLabel={submitLabel} onSubmit={next} error={error}>
      <div className="hk-stack hk-gap-2 dym-career-relations">
        <p className="hk-help" ref={focusStep} key={step} tabIndex={-1}>
          {props.name || CAREER_KINDS[props.kind]} · {field ? `${step + 1} / ${missing.length} · ${interviewLabels[field]}` : '답변 검토'}
        </p>
        {field ? (
          <>
            <div className="hk-field">
              <label className="hk-label" htmlFor="career-interview-answer">
                {field === 'source' ? questions.source : (prompts[field] ?? questions[field])}
              </label>
              <textarea
                id="career-interview-answer"
                key={field}
                className="hk-textarea"
                rows={4}
                maxLength={field === 'source' ? 4000 : 8000}
                value={answers[field] ?? ''}
                onChange={(event) => setAnswers({ ...answers, [field]: event.target.value })}
                aria-describedby="career-interview-hint"
              />
              <p className="hk-help" id="career-interview-hint">
                {field === 'source'
                  ? '근거 자료는 코멘트에만 추가합니다. 개인정보나 기밀을 제외하고 문서 이름만 적어 주세요.'
                  : field === 'result' || field === 'basis'
                    ? '확인한 수치는 단위와 비교 기간, 변경 전후 값을 함께 적어 주세요. 수치가 없으면 관찰한 변화만 적어도 됩니다.'
                    : '아는 내용만 적어 주세요. 빈 답변은 건너뜁니다.'}
              </p>
            </div>
            {!agentMode && step === 0 && request.fields.length > 0 && mode === 'local' && (
              <div className="hk-cluster">
                <button type="button" className="hk-btn hk-btn--sm" onClick={() => void customize()}>
                  AI 맞춤 질문
                </button>
                <p className="hk-help">
                  기본 AI에 분류({CAREER_KINDS[props.kind]}), 주제({request.topic}), 빠진 항목명만 보냅니다.
                </p>
              </div>
            )}
            <p className="hk-help" role="status">
              {mode === 'waiting' && 'AI가 질문을 준비하고 있습니다.'}
              {mode === 'fallback' && 'AI 질문을 가져오지 못해 기본 질문으로 진행합니다.'}
              {field !== 'source' && prompts[field] && 'AI 맞춤 질문입니다.'}
            </p>
          </>
        ) : (
          <>
            <p className="hk-text-ui">
              {!missing.length
                ? '이 기록에서 추가로 물어볼 항목을 찾지 못했습니다.'
                : !answered.length
                  ? '모든 질문을 건너뛰었습니다. 기존 기록은 그대로 유지합니다.'
                  : '답변을 기존 내용 아래에 추가합니다. 편집창에서 저장하면 기록에 반영됩니다.'}
            </p>
            {missing.map((key, index) => (
              <div className="hk-stack hk-gap-2" key={key}>
                <div className="hk-cluster">
                  <span className="hk-label">
                    {interviewLabels[key]}
                    {key === 'source' && ' · 코멘트 전용'}
                  </span>
                  <span className="hk-spacer" />
                  <button
                    className="hk-btn hk-btn--ghost hk-btn--sm"
                    type="button"
                    aria-label={`${interviewLabels[key]} 답변 수정`}
                    onClick={() => setStep(index)}
                  >
                    수정
                  </button>
                </div>
                <p className="hk-text-ui">{answers[key]?.trim() || '건너뜀'}</p>
              </div>
            ))}
          </>
        )}
        {step > 0 && (
          <div className="hk-cluster">
            <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" onClick={() => setStep(step - 1)}>
              이전 질문
            </button>
            {field && (
              <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" onClick={() => setStep(missing.length)}>
                지금까지 답변 검토
              </button>
            )}
          </div>
        )}
      </div>
    </FormDialog>
  );
}
