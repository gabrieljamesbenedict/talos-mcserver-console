import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import '@talos/ui/styles/tokens.css';
import '@talos/ui/styles/base.css';
import { TalosProvider } from './context/TalosContext';
import { ServersProvider } from './context/ServersContext';
import { ToastProvider } from './context/ToastContext';
import { App } from './App';

const isDesktop = typeof window !== 'undefined' && Boolean(window.talosDesktop);
const Router = isDesktop ? HashRouter : BrowserRouter;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Router>
      <ToastProvider>
        <TalosProvider>
          <ServersProvider>
            <App />
          </ServersProvider>
        </TalosProvider>
      </ToastProvider>
    </Router>
  </React.StrictMode>,
);
