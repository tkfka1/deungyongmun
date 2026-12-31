import { useEffect, useState } from 'react';
import type { Basics } from '../../shared/resume.js';
import { onboardingApi } from '../Onboarding';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { toast } from '../ui/hk';

const fields = [
  { key: 'name', label: '이름', type: 'text', maxLength: 100, autoComplete: 'name' },
  { key: 'headline', label: '한 줄 소개', type: 'text', maxLength: 200 },
  { key: 'email', label: '이메일', type: 'email', maxLength: 200, autoComplete: 'email' },
  { key: 'phone', label: '전화번호', type: 'tel', maxLength: 50, autoComplete: 'tel' },
] as const;

export function CareerProfile({ profileId, duration }: { profileId: string; duration: string }) {
  const [saved, setSaved] = useState<Basics | null>(null);
  useEffect(() => {
    let active = true;
    onboardingApi
      .get(profileId)
      .then(({ profile }) => {
        if (active) setSaved(profile);
      })
      .catch((err: Error) => {
        if (active) toast(err.message);
      });
    return () => {
      active = false;
    };
  }, [profileId]);
  const [basics, setBasics] = useState<Basics | null>(null);
  const [links, setLinks] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setLoading(true);
    setError(null);
    try {
      const { profile } = await onboardingApi.get(profileId);
      setBasics(profile ?? { name: '', links: [] });
      setLinks(profile?.links.join('\n') ?? '');
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function save() {
    if (!basics) return;
    setSaving(true);
    setError(null);
    try {
      setSaved(await onboardingApi.saveProfile(profileId, { ...basics, links: links.split('\n') }));
      setBasics(null);
      toast('기본 정보를 저장했습니다.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="dym-portfolio-identity">
        {saved && <strong>{saved.name}</strong>}
        {saved?.headline && <span>{saved.headline}</span>}
        {duration && <span title="인턴 근무 기간을 포함하고 겹치는 달은 한 번만 계산합니다.">근무 기간 {duration}</span>}
        <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" disabled={loading} onClick={() => void open()}>
          <Icon name="pencil" small /> 기본 정보 편집
        </button>
      </div>
      {basics && (
        <FormDialog open title="기본 정보 편집" submitLabel="저장" busy={saving} error={error} onClose={() => setBasics(null)} onSubmit={() => void save()}>
          <p className="hk-text-ui hk-text-muted">새로 만드는 이력서에 이 정보를 채웁니다.</p>
          <div className="dym-two">
            {fields.map(({ key, label, ...input }) => (
              <div key={key} className="hk-field">
                <label className="hk-label" htmlFor={`career-profile-${key}`}>
                  {label}
                </label>
                <input
                  {...input}
                  id={`career-profile-${key}`}
                  className="hk-input"
                  required={key === 'name'}
                  value={basics[key] ?? ''}
                  onChange={(event) => setBasics({ ...basics, [key]: event.target.value })}
                />
              </div>
            ))}
          </div>
          <div className="hk-field">
            <label className="hk-label" htmlFor="career-profile-links">
              링크
            </label>
            <textarea id="career-profile-links" className="hk-textarea" rows={3} value={links} onChange={(event) => setLinks(event.target.value)} />
            <p className="hk-help">주소는 한 줄에 하나씩 입력하세요.</p>
          </div>
        </FormDialog>
      )}
    </>
  );
}
