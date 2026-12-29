// AI 제공자 공통 인터페이스.
// 다른 기능(이력서 가져오기 등)은 AiService.complete만 쓰면 된다.

export interface PromptImage {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
}

export interface CompletionRequest {
  image?: PromptImage;
  /** 시스템 지시. CLI 제공자는 프롬프트 앞에 붙인다. */
  system?: string;
  prompt: string;
  /** 제공자 id. 없으면 설정의 기본 제공자 */
  providerId?: string;
  /** 모델 id. 없으면 제공자 기본값 */
  model?: string;
  /** 제공자가 반환하는 모델 식별자를 별도로 확인한다. */
  reportModel?: boolean;
  /** 응답 조각을 받을 콜백 (스트리밍 가능한 제공자만 호출) */
  onChunk?: (text: string) => void;
  signal?: AbortSignal;
  /** 밀리초. 기본 300000 */
  timeoutMs?: number;
}

export interface CompletionResult {
  text: string;
  providerId: string;
  /** 요청 또는 연결 설정에 지정된 모델. 별칭일 수 있다. */
  model: string | null;
  /** 제공자 응답에 명시된 단일 모델. */
  reportedModel?: string;
}

export interface AiService {
  complete(req: CompletionRequest): Promise<CompletionResult>;
}

export class AiNotConfiguredError extends Error {
  constructor() {
    super('AI 제공자가 설정되지 않았습니다. 설정 탭에서 AI 연결을 추가하세요.');
  }
}
