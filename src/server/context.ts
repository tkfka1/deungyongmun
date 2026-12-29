import type { WebhookEventName } from '../shared/integrations.js';
import type { DatabaseSync } from 'node:sqlite';
import type { AiService } from './ai/types.js';
import type { Config } from './config.js';
import type { Store } from './db.js';
import type { PdfRenderer } from './pdf.js';

export type PublishEvent = (event: WebhookEventName, resource: { id?: string }) => void;

/** 기능 모듈(jobs, profile 등)이 받는 공용 의존성. */
export interface AppContext {
  config: Pick<Config, 'host' | 'account' | 'dataDir'>;
  store: Store;
  /** 기능 모듈이 자기 테이블을 만들고 쓰는 DB 연결 */
  db: DatabaseSync;
  ai: AiService;
  agentMode?: boolean;
  pdf?: Pick<PdfRenderer, 'render'>;
  publish?: PublishEvent;
}

/** 기능 모듈 규칙: migrate(db)로 자기 테이블을 만들고, routes(ctx)로 /api/<이름> 아래 라우트를 돌려준다. */
export interface FeatureModule {
  name: string;
  migrate(db: DatabaseSync): void;
  routes(ctx: AppContext): import('hono').Hono;
}
