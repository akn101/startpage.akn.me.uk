"use client";

import type { CSSProperties } from "react";
import { NotificationPayload, type NotifySource } from "@/lib/notifications";

const SOURCE_CONFIG: Record<NotifySource, { label: string; color: string; icon: string }> = {
  android: { label: "Android", color: "#7ec8a0", icon: "📱" },
  openclaw: { label: "openclaw", color: "#FF5B12", icon: "🤖" },
  aknclient: { label: "aknClient", color: "#ffc88a", icon: "💻" },
  other: { label: "notify", color: "#88c8ff", icon: "🔔" },
};

interface ToastProps {
  toast: NotificationPayload;
  onDismiss: (id: string) => void;
}

function Toast({ toast, onDismiss }: ToastProps) {
  const src = SOURCE_CONFIG[toast.source] ?? SOURCE_CONFIG.other;
  const style = { "--toast-accent": src.color } as CSSProperties;
  return (
    <div className="toast-item" style={style}>
      <span className="toast-icon" aria-hidden="true">{src.icon}</span>
      <div className="toast-content">
        <div className="toast-meta">
          <span className="toast-source" style={{ color: src.color }}>{src.label}</span>
          {toast.title && <span className="toast-title">{toast.title}</span>}
        </div>
        {toast.body && <span className="toast-body">{toast.body}</span>}
      </div>
      <button
        type="button"
        className="toast-dismiss"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        title="Dismiss notification"
      >
        ✕
      </button>
    </div>
  );
}

interface Props {
  toasts: NotificationPayload[];
  onDismiss: (id: string) => void;
}

export default function NotificationToast({ toasts, onDismiss }: Props) {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack" role="status" aria-live="polite" aria-label="Notifications">
      {toasts.map((t) => <Toast key={t.id} toast={t} onDismiss={onDismiss} />)}
    </div>
  );
}
