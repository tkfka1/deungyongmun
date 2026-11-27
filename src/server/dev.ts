// 개발용 진입점 (npm run dev). 빌드 없이 소스로 서버를 띄운다.
import { main } from './cli.js';

main(process.argv.slice(2)).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
