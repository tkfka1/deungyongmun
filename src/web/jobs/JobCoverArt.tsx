import { useState } from 'react';
import type { JobPosting } from '../../shared/job.js';
import { coverUrl } from './api';

// 모든 이미지는 현재 프로필을 확인하는 같은 서버에서만 읽는다.
// 제목과 회사명은 실제 텍스트로 표시하므로 장식 이미지에는 대체 텍스트를 중복하지 않는다.
export function JobCoverArt({ job, size }: { job: JobPosting; size: 'wide' | 'thumb' }) {
  const [failed, setFailed] = useState('');
  const cover = job.cover ?? job.companyCover;
  if (cover && cover.revision !== failed) {
    const id = job.cover ? job.id : job.companyCover!.jobId;
    return (
      <img
        className="dym-job-art"
        key={cover.revision}
        data-kind={cover.kind}
        src={coverUrl(id, cover.revision, size)}
        alt=""
        referrerPolicy="no-referrer"
        loading={size === 'thumb' ? 'lazy' : 'eager'}
        fetchPriority={size === 'wide' ? 'high' : 'auto'}
        onError={() => setFailed(cover.revision)}
      />
    );
  }
  const initials = Array.from(job.company.trim()).slice(0, 2).join('').toUpperCase();
  return (
    <span className="dym-job-art dym-job-initial" aria-hidden="true">
      {initials}
    </span>
  );
}
