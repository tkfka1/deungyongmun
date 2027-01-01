import { answerScore, interviewCriteria, type MockInterview } from '../../shared/mockInterview';
import { Icon } from '../ui/Icon';

export function InterviewReport({ record }: { record: MockInterview }) {
  const { answers } = record;
  return (
    <>
      <section className="dym-interview-report" aria-label="면접 평가">
        <div className="dym-interview-score">
          <h2>종합 점수</h2>
          <strong>{record.score}점</strong>
          <span> / 100점</span>
          <p>질문 {answers.length}개의 평균</p>
        </div>
        <dl className="dym-interview-marks">
          {interviewCriteria.map(({ key, label, guide }) => {
            const n = Math.round((10 * answers.reduce((sum, a) => sum + a.scores[key], 0)) / answers.length) / 10;
            return (
              <div key={key}>
                <dt title={guide}>{label}</dt>
                <dd>
                  <span aria-hidden="true">
                    <span style={{ width: n * 4 + '%' }} />
                  </span>
                  {n} / 25
                </dd>
              </div>
            );
          })}
        </dl>
      </section>
      <section className="dym-interview-notes" aria-label="종합 피드백">
        <h2>총평</h2>
        <p>{record.summary}</p>
        <div className="dym-interview-points">
          <div>
            <h3>잘한 점</h3>
            <ul>
              {record.strengths.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3>다음에 보완할 점</h3>
            <ul>
              {record.improvements.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>
      <section aria-label="면접 문답" className="dym-interview-answers">
        <h2>질문별 피드백</h2>
        {answers.map((a, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 저장 후 문항 순서는 고정되고 같은 질문이 반복될 수 있다.
          <details key={index} open={index === 0}>
            <summary>
              <span className="dym-interview-index">Q{index + 1}</span>
              <strong>{a.question}</strong>
              <span>{answerScore(a.scores)}점</span>
              <Icon name="chevron-down" small />
            </summary>
            <div className="dym-interview-review">
              <h3>내 답변</h3>
              <p>{a.answer}</p>
              <div className="dym-interview-feedback">
                <h3>평가</h3>
                <p>{a.feedback}</p>
                <h3>다시 답한다면</h3>
                <p>{a.suggestion}</p>
                <ul>
                  {interviewCriteria.map(({ key, label }) => (
                    <li key={key}>
                      {label} <strong>{a.scores[key]}</strong> / 25
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </details>
        ))}
      </section>
    </>
  );
}
