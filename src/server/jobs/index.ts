// 공고 대시보드 + 지원 현황. /api/jobs 아래에 붙는다.
import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type { AppContext, FeatureModule } from '../context.js';

export const jobsModule: FeatureModule = {
  name: 'jobs',
  migrate(_db: DatabaseSync) {},
  routes(_ctx: AppContext) {
    return new Hono();
  },
};
