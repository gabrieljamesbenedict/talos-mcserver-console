import React, { createContext, useCallback, useContext, useState } from 'react';

export type ToastKind = 'info' | 'success' | 'warn' | 'error';

interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

interface ToastContextValue {
  toast: (message: string, kind?: ToastKind) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let nextId = 1;

const ACCENT_BY_KIND: Record<ToastKind, string> = {
  info: 'var(--accent)',
  success: 'var(--status-online)',
  warn: 'var(--status-warn)',
  error: 'var(--status-danger)',
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = nextId++;
    setItems((prev) => [...prev.slice(-4), { id, message, kind }]);
    setTimeout(() => dismiss(id), 4500);
  }, [dismiss]);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        style={{
          position: 'fixed',
          right: 16,
          bottom: 16,
          zIndex: 9999,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          maxWidth: 340,
          pointerEvents: 'none',
        }}
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            onClick={() => dismiss(item.id)}
            style={{
              pointerEvents: 'auto',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              borderLeft: `3px solid ${ACCENT_BY_KIND[item.kind]}`,
              borderRadius: 'var(--radius-sm)',
              padding: '9px 12px',
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              color: 'var(--text-primary)',
              boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
              cursor: 'pointer',
            }}
          >
            {item.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
