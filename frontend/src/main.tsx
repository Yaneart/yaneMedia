import '@fontsource-variable/manrope';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from '@/app/App';
import { installHints } from '@/shared/ui/hints';

const disposeHints = installHints();
if (import.meta.hot) import.meta.hot.dispose(disposeHints);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
