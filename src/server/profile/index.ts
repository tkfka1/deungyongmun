// 이력서 편집·가져오기. /api/editor 아래에 붙는다.
import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type { AppContext, FeatureModule } from '../context.js';

export const profileModule: FeatureModule = {
  name: 'editor',
  migrate(_db: DatabaseSync) {},
  routes(_ctx: AppContext) {
    return new Hono();
  },
};
