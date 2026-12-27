import { useState, useEffect, useCallback, useRef } from "react";
import { signedInHere, USER_KEYS, writeUserKey } from "@/utils/userStorage";

export interface AppNotification {
  id: string;
  type: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  timestamp: number;
  read: boolean;
}

const STORE_KEY = USER_KEYS.notifications;

function loadNotifications(): AppNotification[] {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
  } catch { return []; }
}

export function useNotifications() {
  const [notifications, setNotifications] = useState<AppNotification[]>(loadNotifications);
  // Saved for the person signed in when the page opened, and no one after them (review of G7, round 2).
  const owner = useRef(signedInHere());
  const saveNotifications = useCallback((list: AppNotification[]) => {
    writeUserKey(STORE_KEY, JSON.stringify(list), owner.current);
  }, []);

  /**
   * Add a notification. If `stableId` is supplied (e.g. "itc-aging-2026-05-10"),
   * we skip when a notification with that ID already exists — letting compliance
   * scanners run on every load without spamming the user. Random UUID is used
   * when no stableId is provided.
   */
  const add = useCallback((n: Omit<AppNotification, "id" | "timestamp" | "read"> & { stableId?: string }) => {
    setNotifications((prev) => {
      if (n.stableId && prev.some((existing) => existing.id === n.stableId)) {
        return prev;  // dedup
      }
      const newNotification: AppNotification = {
        type: n.type,
        title: n.title,
        message: n.message,
        // 8 hex chars (= 32 bits of entropy) collided when two
        // notifications were dispatched in the same render frame and
        // broke per-ID mark-read. Use the full UUID; it's tiny on the
        // wire (≤50 bytes), and we still respect explicit stableIds.
        id: n.stableId || crypto.randomUUID(),
        timestamp: Date.now(),
        read: false,
      };
      const updated = [newNotification, ...prev].slice(0, 50);
      saveNotifications(updated);
      return updated;
    });
  }, [saveNotifications]);

  const markRead = useCallback((id: string) => {
    setNotifications((prev) => {
      const updated = prev.map((n) => n.id === id ? { ...n, read: true } : n);
      saveNotifications(updated);
      return updated;
    });
  }, [saveNotifications]);

  const markAllRead = useCallback(() => {
    setNotifications((prev) => {
      const updated = prev.map((n) => ({ ...n, read: true }));
      saveNotifications(updated);
      return updated;
    });
  }, [saveNotifications]);

  const clear = useCallback(() => {
    setNotifications([]);
    saveNotifications([]);
  }, [saveNotifications]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  // Listen for cross-component notifications
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail) add(detail);
    };
    window.addEventListener("app-notification", handler);
    return () => window.removeEventListener("app-notification", handler);
  }, [add]);

  return { notifications, unreadCount, add, markRead, markAllRead, clear };
}

// Helper to dispatch notification from anywhere
export function pushNotification(n: Omit<AppNotification, "id" | "timestamp" | "read"> & { stableId?: string }) {
  window.dispatchEvent(new CustomEvent("app-notification", { detail: n }));
}
