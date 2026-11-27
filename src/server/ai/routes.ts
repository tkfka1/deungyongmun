// AI 연결 설정, 채팅, 수정 제안. /api/ai 아래에 붙는다. (구현 중)
import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type { AppContext, FeatureModule } from '../context.js';

export const aiModule: FeatureModule = {
  name: 'ai',
  migrate(_db: DatabaseSync) {},
  routes(_ctx: AppContext) {
    return new Hono();
  },
};
