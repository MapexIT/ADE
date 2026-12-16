import { catchWindowErrors, reportError } from './lib/report-error.ts'; // HI-20: first, so it is there when the rest fails
import { MotionConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './lib/bridge.ts';
import './lib/drop-guard.ts';
import './lib/monaco.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './styles.css';

catchWindowErrors();

createRoot(document.getElementById('root')!, {
  // HI-20: what even the outermost boundary could not catch (an error in the boundary itself).
  onUncaughtError: (error, info) => reportError(error, 'Drawing the window', { extra: info.componentStack ? `Components:${info.componentStack}` : null }),
}).render(
  <StrictMode>
    <ErrorBoundary where="The window" kind="window">
      <MotionConfig reducedMotion="user">
        <App />
      </MotionConfig>
    </ErrorBoundary>
  </StrictMode>,
);
