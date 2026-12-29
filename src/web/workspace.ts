// 이력서 탭과 AI 채팅이 함께 쓰는 상태: 선택한 이력서, 체크, 대화, 제안, 맞춤 대상 공고.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collectItems, type Annotation } from '../shared/resume.js';
import { aiApi, type JobSummary, type Message, type Proposal, type ProviderView } from './aiApi';
import { api, type ResumeDetails, type ResumeSummary } from './api';
import { agentMode } from './agentMode';
import { jobsApi } from './jobs/api';

export interface Checked {
  itemId: string;
  text: string;
  comment: string;
}

interface DocumentRequest {
  id: string;
  jobId: string | null;
}

export function useWorkspace() {
  const [list, setList] = useState<ResumeSummary[] | null>(null);
  const [record, setRecord] = useState<ResumeDetails | null>(null);
  const [loadedDocument, setLoadedDocument] = useState<DocumentRequest | null>(null);
  const [documentError, setDocumentError] = useState<(DocumentRequest & { message: string }) | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<{ resumeId: string; job: JobSummary } | null>(null);
  const [dismissed, setDismissed] = useState<{ resumeId: string; jobId: string } | null>(null);
  const recordId = record?.id ?? null;
  const job = target?.resumeId === recordId && (dismissed?.resumeId !== recordId || dismissed?.jobId !== target.job.id) ? target.job : null;
  const jobId = job?.id ?? null;
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const resumeIdRef = useRef<string | null>(null);
  const requestRef = useRef<DocumentRequest | null>(null);
  const loadVersion = useRef(0);

  const fail = useCallback((e: unknown) => setError((e as Error).message), []);

  const loadResume = useCallback(async (id: string, requestedJob?: string | null) => {
    const version = ++loadVersion.current;
    const previous = requestRef.current;
    const jobId = requestedJob === undefined && previous?.id === id ? previous.jobId : (requestedJob ?? null);
    const request = { id, jobId };
    requestRef.current = request;
    resumeIdRef.current = id;
    setDocumentError(null);
    try {
      const [r, a, t, job] = await Promise.all([
        api.resume(id),
        api.annotations(id),
        agentMode ? { messages: [], proposals: [], running: false } : aiApi.thread(id),
        jobsApi.resumeTarget(id, jobId),
      ]);
      if (loadVersion.current !== version) return;
      setRecord(r);
      setLoadedDocument(request);
      setTarget(job ? { resumeId: id, job } : null);
      setAnnotations(a);
      setMessages(t.messages);
      setProposals(t.proposals);
      setRunning(t.running);
    } catch (e) {
      if (loadVersion.current !== version) return;
      setDocumentError({ ...request, message: (e as Error).message });
      throw e;
    }
  }, []);

  const selectResume = useCallback((id: string, jobId?: string | null) => loadResume(id, jobId).catch(fail), [loadResume, fail]);

  const reloadList = useCallback(async () => {
    const rs = await api.resumes();
    setList(rs);
    return rs;
  }, []);

  useEffect(() => {
    if (agentMode) return;
    aiApi
      .providers()
      .then(setProviders)
      .catch(() => setProviders([]));
  }, []);

  const items = useMemo(() => (record ? collectItems(record.data) : new Map<string, { id: string; text: string }>()), [record]);
  const checked: Checked[] = useMemo(
    () => annotations.filter((a) => items.has(a.itemId)).map((a) => ({ itemId: a.itemId, text: items.get(a.itemId)!.text, comment: a.comment })),
    [annotations, items],
  );
  const pending = useMemo(() => proposals.filter((p) => p.status === 'pending'), [proposals]);

  const toggleCheck = useCallback(
    async (itemId: string) => {
      if (!record) return;
      try {
        if (annotations.some((a) => a.itemId === itemId)) {
          await api.deleteAnnotation(record.id, itemId);
          setAnnotations((prev) => prev.filter((a) => a.itemId !== itemId));
        } else {
          const a = await api.saveAnnotation(record.id, itemId, '');
          setAnnotations((prev) => [...prev, a]);
        }
      } catch (e) {
        fail(e);
      }
    },
    [record, annotations, fail],
  );

  const saveComment = useCallback(
    async (itemId: string, comment: string) => {
      if (!record) return;
      try {
        const a = await api.saveAnnotation(record.id, itemId, comment);
        setAnnotations((prev) => prev.map((x) => (x.itemId === itemId ? a : x)));
      } catch (e) {
        fail(e);
      }
    },
    [record, fail],
  );

  /** 제안을 처리한 뒤 이력서·체크·제안을 다시 읽는다. */
  const refreshAfterDecision = useCallback(async () => {
    if (record) await loadResume(record.id);
  }, [record, loadResume]);

  const accept = useCallback(
    async (proposalId: string, text?: string) => {
      try {
        await aiApi.accept(proposalId, text);
      } catch (e) {
        fail(e);
      }
      await refreshAfterDecision().catch(fail);
    },
    [refreshAfterDecision, fail],
  );

  const reject = useCallback(
    async (proposalId: string) => {
      try {
        const r = await aiApi.reject(proposalId);
        setProposals(r.proposals);
      } catch (e) {
        fail(e);
      }
    },
    [fail],
  );

  const acceptSafe = useCallback(async () => {
    if (!record) return;
    try {
      await aiApi.acceptSafe(record.id);
    } catch (e) {
      fail(e);
    }
    await refreshAfterDecision().catch(fail);
  }, [record, refreshAfterDecision, fail]);

  const rejectAll = useCallback(async () => {
    if (!record) return;
    try {
      setProposals((await aiApi.rejectAll(record.id)).proposals);
    } catch (e) {
      fail(e);
    }
  }, [record, fail]);

  const send = useCallback(
    async (message: string, providerId?: string, model?: string) => {
      if (!record || !message.trim()) return;
      const resumeId = record.id;
      setRunning(true);
      setError(null);
      // 보낸 말은 바로 보여 준다.
      const temp: Message = {
        id: `temp-${Date.now()}`,
        resumeId,
        role: 'user',
        content: message,
        jobId,
        providerId: providerId ?? null,
        questions: [],
        coverage: [],
        checkedIds: checked.map((c) => c.itemId),
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, temp]);
      try {
        await aiApi.chat(resumeId, { message, jobId, providerId, model });
      } catch (e) {
        if (!(e as { body?: { messages?: unknown } }).body?.messages) fail(e);
      } finally {
        if (resumeIdRef.current === resumeId) {
          const t = await aiApi.thread(resumeId).catch(() => null);
          if (resumeIdRef.current === resumeId) {
            if (t) {
              setMessages(t.messages);
              setProposals(t.proposals);
            }
            setRunning(false);
          }
        }
      }
    },
    [record, jobId, checked, fail],
  );

  const clearThread = useCallback(async () => {
    if (!record) return;
    await aiApi.clearThread(record.id).catch(fail);
    await loadResume(record.id).catch(fail);
  }, [record, loadResume, fail]);

  const reloadProviders = useCallback(() => aiApi.providers().then(setProviders).catch(fail), [fail]);

  return {
    list,
    record,
    loadedDocument,
    documentError,
    items,
    annotations,
    checked,
    messages,
    proposals,
    pending,
    running,
    error,
    setError,
    job,
    clearJob: () => target && setDismissed({ resumeId: target.resumeId, jobId: target.job.id }),
    restoreJob: () => setDismissed(null),
    providers,
    reloadProviders,
    reloadList,
    selectResume,
    toggleCheck,
    saveComment,
    accept,
    reject,
    acceptSafe,
    rejectAll,
    send,
    clearThread,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
