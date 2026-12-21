import React from 'react';
import ReactDOM from 'react-dom/client';
import { AlertApp } from './AlertApp';
import { applyStoredLook } from './utils/layout';
import './styles/tokens.css';
import './styles/app.css';
import './styles/alert.css';

applyStoredLook();
window.addEventListener('storage', applyStoredLook);
ReactDOM.createRoot(document.getElementById('alert-root')!).render(
  <React.StrictMode>
    <AlertApp />
  </React.StrictMode>
);
