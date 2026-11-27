export interface JobsViewProps {
  /** "이 공고에 맞춰 이력서 고치기" → 이력서 탭으로 이동 */
  onTailor: (jobId: string) => void;
}

export function JobsView(_props: JobsViewProps) {
  return <div className="placeholder"><h2>공고</h2><p>준비 중입니다.</p></div>;
}
