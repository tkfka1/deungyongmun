import { api, type ServerInfo } from './api';

// 서버가 직접 제공자를 주입한 경우에만 이전 화면을 연다. 설정 조회 실패 시에도 모델 요청은 하지 않는다.
export let agentMode = true;
export let serverInfo: Promise<ServerInfo>;
export async function loadMode() {
  serverInfo = api.info();
  const info: (ServerInfo & { agentMode?: boolean }) | null = await serverInfo.catch(() => null);
  agentMode = info?.agentMode !== false;
}
