import type { JobPosting } from '../../shared/job';

export type JobDraft = Record<'company' | 'title' | 'location' | 'experience' | 'url' | 'description', string>;

export function jobDraft(job?: JobPosting): JobDraft {
  return {
    company: job?.company ?? '',
    title: job?.title ?? '',
    location: job?.location ?? '',
    experience: job?.experience ?? '',
    url: job?.url ?? '',
    description: job?.description ?? '',
  };
}

interface Props {
  mode: 'add' | 'edit';
  value: JobDraft;
  onChange: (field: keyof JobDraft, value: string) => void;
}

export function JobFields({ mode, value, onChange }: Props) {
  return (
    <>
      <div className="dym-two">
        {(
          [
            ['company', '회사명', 200],
            ['title', '공고명', 300],
          ] as const
        ).map(([field, label, maxLength]) => (
          <div className="hk-field" key={field}>
            <label className="hk-label" htmlFor={`${mode}-job-${field}`}>
              {label}
            </label>
            <input
              className="hk-input"
              id={`${mode}-job-${field}`}
              required
              maxLength={maxLength}
              value={value[field]}
              autoFocus={field === 'company'}
              onChange={(e) => onChange(field, e.target.value)}
            />
          </div>
        ))}
      </div>
      <div className="dym-two">
        {(
          [
            ['location', '근무지'],
            ['experience', '경력'],
          ] as const
        ).map(([field, label]) => (
          <div className="hk-field" key={field}>
            <label className="hk-label" htmlFor={`${mode}-job-${field}`}>
              {label} <span className="hk-label__optional">(선택)</span>
            </label>
            <input className="hk-input" id={`${mode}-job-${field}`} maxLength={200} value={value[field]} onChange={(e) => onChange(field, e.target.value)} />
          </div>
        ))}
      </div>
      <div className="hk-field">
        <label className="hk-label" htmlFor={`${mode}-job-url`}>
          원문 주소 <span className="hk-label__optional">(선택)</span>
        </label>
        <input className="hk-input" id={`${mode}-job-url`} type="url" maxLength={2000} value={value.url} onChange={(e) => onChange('url', e.target.value)} />
      </div>
      <div className="hk-field">
        <label className="hk-label" htmlFor={`${mode}-job-desc`}>
          공고 본문
        </label>
        <textarea
          className="hk-textarea"
          id={`${mode}-job-desc`}
          rows={7}
          maxLength={50000}
          required={mode === 'add'}
          value={value.description}
          onChange={(e) => onChange('description', e.target.value)}
        />
      </div>
    </>
  );
}
