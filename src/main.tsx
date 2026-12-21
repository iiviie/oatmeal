import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { applyStoredLook } from './utils/layout';
import './styles/tokens.css';
import './styles/app.css';
import './styles/layout.css';
import './styles/palette.css';

applyStoredLook();
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary message="Oatmeal ran into a display problem. Your recordings are still saved on disk.">
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
