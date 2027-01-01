// 「누가 쓰나요?」 프로필 고르기. 프로필 관리(이름, 색, PIN, 삭제)와 프로필 추가도 여기서 한다.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { COLOR_LABEL, initial, type Profile, type ProfileColor, profilesApi, type ProfilesState } from './profilesApi';
import { useDialogs } from './ui/dialogs';
import { FormDialog } from './ui/FormDialog';
import { toast } from './ui/hk';
import { Icon } from './ui/Icon';

function PinField({ id, label, value, onChange, autoFocus }: { id: string; label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <div className="hk-field">
      <label className="hk-label" htmlFor={id}>
        {label}
      </label>
      <input
        className="hk-input dym-pin-input"
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        pattern="\d{4}"
        maxLength={4}
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
      />
    </div>
  );
}

function Swatches({ value, colors, onChange }: { value: ProfileColor; colors: ProfileColor[]; onChange: (c: ProfileColor) => void }) {
  return (
    <div className="hk-field">
      <span className="hk-label" id="swatch-label">
        아바타 색
      </span>
      <div className="dym-swatches" role="radiogroup" aria-labelledby="swatch-label">
        {colors.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={value === c}
            aria-label={COLOR_LABEL[c]}
            className={`dym-swatch dym-face--${c}`}
            onClick={() => onChange(c)}
          />
        ))}
      </div>
    </div>
  );
}

type Editing = { mode: 'add' } | { mode: 'edit' | 'copy'; profile: Profile } | null;
const museUnavailable = 'Muse 연결 설정이 필요합니다.';

export function ProfileGate({ state, onEntered, onChanged }: { state: ProfilesState; onEntered: (id: string) => void; onChanged: () => Promise<void> }) {
  const dialogs = useDialogs();
  const [manage, setManage] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [unlocking, setUnlocking] = useState<Profile | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState<ProfileColor>('crimson');
  const [pinOn, setPinOn] = useState(false);
  const [pin, setPin] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [setupBlocked, setSetupBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const needsSetup = state.museRequired && !state.museAvailable;

  useEffect(() => {
    document.title = '누가 쓰나요? · 登龍門';
    heading.current?.focus();
  }, []);

  const choose = async (p: Profile) => {
    if (manage) return openEdit(p);
    if (p.locked) {
      setError(null);
      setPin('');
      setUnlocking(p);
      return;
    }
    try {
      await profilesApi.select(p.id);
      onEntered(p.id);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const openAdd = () => {
    if (needsSetup) return setSetupBlocked(true);
    setError(null);
    setName('');
    setColor(state.colors[state.profiles.length % state.colors.length] ?? 'crimson');
    setPinOn(false);
    setPin('');
    setEditing({ mode: 'add' });
  };

  const openEdit = (p: Profile) => {
    setError(null);
    setName(p.name);
    setColor(p.color);
    setPinOn(p.locked);
    setPin('');
    setCurrentPin('');
    setEditing({ mode: 'edit', profile: p });
  };

  const unlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!unlocking || busy) return;
    if (pin.length !== 4) return setError('PIN 숫자 4자리를 입력해 주세요.');
    setBusy(true);
    try {
      await profilesApi.select(unlocking.id, pin);
      const id = unlocking.id;
      setUnlocking(null);
      onEntered(id);
    } catch (err) {
      setError((err as Error).message);
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing || busy) return;
    if (editing.mode !== 'edit' && needsSetup) return setError(museUnavailable);
    if (!name.trim()) return setError('프로필 이름을 입력해 주세요.');
    if (editing.mode !== 'copy' && pinOn && pin.length !== 4 && (editing.mode === 'add' || !editing.profile.locked))
      return setError('PIN 숫자 4자리를 입력해 주세요.');
    if (editing.mode !== 'copy' && pinOn && pin && pin.length !== 4) return setError('새 PIN은 숫자 4자리입니다.');
    setBusy(true);
    setError(null);
    try {
      if (state.museRequired && editing.mode !== 'edit') {
        await profilesApi.enroll({
          name: name.trim(),
          ...(editing.mode === 'copy'
            ? { sourceId: editing.profile.id, ...(editing.profile.locked && { pin: currentPin }) }
            : { color, ...(pinOn && { pin }) }),
        });
        await onChanged();
        setEditing(null);
      } else if (editing.mode === 'add') {
        const p = await profilesApi.create({ name: name.trim(), color, ...(pinOn ? { pin } : {}) });
        onEntered(p.id);
      } else if (editing.mode === 'copy') {
        await profilesApi.copy(editing.profile.id, { name: name.trim(), ...(editing.profile.locked && { pin: currentPin }) });
        setEditing(null);
        toast('프로필 복사본을 만들었습니다.');
        await onChanged();
      } else {
        const p = editing.profile;
        const pinChange = !pinOn ? (p.locked ? null : undefined) : pin ? pin : undefined;
        await profilesApi.update(p.id, {
          name: name.trim(),
          color,
          ...(pinChange !== undefined && { pin: pinChange }),
          ...(p.locked && { currentPin }),
        });
        setEditing(null);
        toast('프로필을 저장했습니다.');
        await onChanged();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!editing || editing.mode !== 'edit') return;
    const p = editing.profile;
    const ok = await dialogs.confirm({
      title: `「${p.name}」 프로필을 삭제할까요?`,
      body: '이 프로필의 이력서와 버전 기록, 공고, 지원 기록, 모의면접 기록, AI 대화가 모두 지워집니다. 삭제한 뒤에는 되돌릴 수 없습니다.',
      action: '프로필 삭제',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await profilesApi.remove(p.id, p.locked ? currentPin : undefined);
      setEditing(null);
      toast('프로필을 삭제했습니다.');
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canAdd = state.profiles.length < 8;
  const addLabel = state.museRequired ? 'Muse 연결하기' : editing?.mode === 'copy' ? '복사본 만들기' : '프로필 만들기';

  return (
    <main className="dym-gate" id="main">
      <span className="dym-logo dym-gate__logo">
        <span lang="zh-Hant">登龍門</span>
        <span className="hk-visually-hidden">등용문</span>
      </span>
      <h1 tabIndex={-1} ref={heading}>
        {manage ? '프로필 관리' : '누가 쓰나요?'}
      </h1>
      <ul className="dym-gate__list">
        {state.profiles.map((p) => (
          <li key={p.id}>
            <button
              className="dym-tile"
              type="button"
              aria-label={manage ? `${p.name} 프로필 편집` : `${p.name}${p.locked ? ' (PIN 잠금)' : ''}`}
              onClick={() => void choose(p)}
            >
              <span className={`dym-tile__face dym-face--${p.color}`} aria-hidden="true">
                {initial(p.name)}
                {p.locked && !manage && <Icon name="lock" className="dym-tile__lock" />}
                {manage && (
                  <span className="dym-tile__edit">
                    <Icon name="pencil" />
                  </span>
                )}
              </span>
              <span>{p.name}</span>
            </button>
          </li>
        ))}
        {canAdd && (
          <li>
            <button className="dym-tile" type="button" onClick={openAdd}>
              <span className="dym-tile__face dym-tile__face--add" aria-hidden="true">
                <Icon name="plus" />
              </span>
              <span>프로필 추가</span>
            </button>
          </li>
        )}
      </ul>
      {setupBlocked && needsSetup && (
        <p role="alert" className="hk-text-danger">
          {museUnavailable}
        </p>
      )}
      <button className="dym-outline-btn" type="button" aria-pressed={manage} onClick={() => setManage((m) => !m)}>
        {manage ? '완료' : '프로필 관리'}
      </button>

      <FormDialog
        open={!!unlocking}
        title={unlocking ? `${unlocking.name} 프로필 PIN` : ''}
        submitLabel="들어가기"
        busy={busy}
        error={error}
        onClose={() => setUnlocking(null)}
        onSubmit={(e) => void unlock(e)}
      >
        <p>이 프로필은 PIN으로 잠겨 있습니다.</p>
        <PinField id="unlock-pin" label="PIN 숫자 4자리" value={pin} onChange={setPin} autoFocus />
      </FormDialog>

      <FormDialog
        open={!!editing}
        title={editing?.mode === 'copy' ? '프로필 복사' : editing?.mode === 'add' ? '프로필 추가' : '프로필 편집'}
        submitLabel={editing?.mode === 'edit' ? '변경 사항 저장' : addLabel}
        busy={busy}
        error={error}
        onClose={() => setEditing(null)}
        onSubmit={(e) => void save(e)}
      >
        <div className="hk-field">
          <label className="hk-label" htmlFor="profile-name">
            이름
          </label>
          <input className="hk-input" id="profile-name" value={name} maxLength={20} autoFocus onChange={(e) => setName(e.target.value)} />
        </div>
        {editing?.mode === 'copy' ? (
          <p className="hk-text-ui hk-text-muted">
            「{editing.profile.name}」의 이력서와 버전 기록, 경력, 공고, 지원 기록, 완료한 모의면접과 AI 작업 내역을 복사합니다. 잠긴 프로필은 같은 PIN을
            사용합니다.
          </p>
        ) : (
          <>
            <Swatches value={color} colors={state.colors} onChange={setColor} />
            <label className="hk-switch hk-switch--row">
              <input type="checkbox" role="switch" checked={pinOn} onChange={(e) => setPinOn(e.target.checked)} />
              <span>
                PIN으로 잠그기<span className="hk-row-desc">이 프로필에 들어갈 때 숫자 4자리를 묻습니다.</span>
              </span>
            </label>
            {pinOn && (
              <PinField
                id="profile-pin"
                label={editing?.mode === 'edit' && editing.profile.locked ? '새 PIN (바꿀 때만)' : 'PIN 숫자 4자리'}
                value={pin}
                onChange={setPin}
              />
            )}
          </>
        )}
        {editing && editing.mode !== 'add' && editing.profile.locked && (
          <PinField id="profile-current-pin" label="지금 PIN" value={currentPin} onChange={setCurrentPin} />
        )}
        {editing?.mode === 'edit' && (
          <div>
            <button
              className="hk-btn hk-btn--sm"
              type="button"
              disabled={busy}
              onClick={() => {
                if (needsSetup) return setError(museUnavailable);
                const profile = editing.profile;
                setName(profile.name.slice(0, 17) + ' 복사');
                setCurrentPin('');
                setError(null);
                setEditing({ mode: 'copy', profile });
                document.getElementById('profile-name')?.focus();
              }}
            >
              <Icon name="copy" small />
              프로필 복사
            </button>
          </div>
        )}
        {editing?.mode === 'edit' && !editing.profile.main && (
          <div>
            <button className="hk-btn hk-btn--danger-subtle hk-btn--sm" type="button" disabled={busy} onClick={() => void remove()}>
              <Icon name="trash" small />
              프로필 삭제
            </button>
          </div>
        )}
      </FormDialog>
    </main>
  );
}
