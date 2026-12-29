import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
import '@fontsource/noto-serif-kr/900.css';
import 'hkaiservice/css';
import { loadMode } from './agentMode';
import { App } from './App';
import './theme.css';
import './styles.css';
import { installProfileGuard } from './ui/http';

document.documentElement.dataset.theme = 'dark';
installProfileGuard();

void loadMode().then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
