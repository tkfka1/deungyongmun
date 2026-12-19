import { useId, useState } from 'react';
import { coaching, practiceQuestions } from './practiceQuestions';
import './Practice.css';

interface Props {
  pages: string[];
  position: string;
}

export function Practice({ pages, position }: Props) {
  const [session, setSession] = useState<Props>();
  if (!session || session.position !== position || session.pages.length !== pages.length || session.pages.some((text, i) => text !== pages[i])) {
    return (
      <button className="hk-btn hk-btn--sm" type="button" onClick={() => setSession({ pages, position })}>
        면접 연습
      </button>
    );
  }
  return <PracticeSession {...session} onEnd={() => setSession(undefined)} />;
}

function PracticeSession({ pages, position, onEnd }: Props & { onEnd: () => void }) {
  const [items] = useState(() => practiceQuestions(pages, position));
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<string[]>(() => items.map(() => ''));
  const [checked, setChecked] = useState(false);
  const id = useId();
  const current = items[index];
  const answer = answers[index];

  function move(next: number) {
    setIndex(next);
    setChecked(false);
  }

  return (
    <section aria-label="면접 연습" className="dym-practice hk-stack hk-gap-2">
      <div className="hk-cluster">
        <strong aria-live="polite">면접 연습{current && ` · ${index + 1} / ${items.length}`}</strong>
        <span className="hk-spacer" />
        <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" onClick={onEnd}>
          연습 종료
        </button>
      </div>
      {!current ? (
        <p className="hk-help">제출 PDF에서 질문에 쓸 경력 문장을 찾지 못했습니다. 추출된 본문을 확인해 주세요.</p>
      ) : (
        <>
          <blockquote className="dym-practice-quote" aria-live="polite">
            <span className="hk-help">제출 PDF {current.page}쪽</span>
            <p className="hk-text-ui">{current.text}</p>
          </blockquote>
          <div className="hk-field">
            <label htmlFor={id} className="hk-label">
              {current.question}
            </label>
            <textarea
              id={id}
              key={index}
              className="hk-textarea"
              rows={4}
              maxLength={4000}
              value={answer}
              aria-describedby={`${id}-hint`}
              onChange={(event) => {
                setAnswers(answers.map((value, i) => (i === index ? event.target.value : value)));
                setChecked(false);
              }}
            />
            <p className="hk-help" id={`${id}-hint`}>
              이 화면에서만 답변을 점검합니다. 연습을 종료하면 답변은 사라집니다.
            </p>
          </div>
          {checked && (
            <div role="status" className="hk-stack hk-gap-2">
              <strong className="hk-label">답변 다듬기</strong>
              <ul className="dym-practice-tips hk-text-ui">
                {coaching(answer, current.angle).map((tip) => (
                  <li key={tip}>{tip}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="hk-cluster">
            <button type="button" className="hk-btn hk-btn--primary hk-btn--sm" disabled={!answer.trim()} onClick={() => setChecked(true)}>
              답변 점검
            </button>
            <span className="hk-spacer" />
            <button type="button" className="hk-btn hk-btn--sm" disabled={index === 0} onClick={() => move(index - 1)}>
              이전
            </button>
            <button type="button" className="hk-btn hk-btn--sm" onClick={() => move((index + 1) % items.length)}>
              {index === items.length - 1 ? '첫 질문' : '다음'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
