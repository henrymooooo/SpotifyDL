import { useCallback, useEffect, useState } from "react";
import { NotificationBannerItem } from "../types";
import { getTargetBackendUrl } from "./api";

// Global dispatch helper to trigger notifications from anywhere in the app
export function notify(item: {
  title: string;
  message: string;
  status?: "Completed" | "Failed" | "Cancelled" | "Downloading" | "success" | "warning" | "error" | "info" | string;
  thumbnail?: string;
  url?: string;
  id?: string;
}) {
  if (typeof window === "undefined") return;
  const notif: NotificationBannerItem = {
    id: item.id || `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    title: item.title,
    message: item.message,
    status: item.status || "info",
    thumbnail: item.thumbnail,
    url: item.url,
    timestamp: new Date(),
  };
  window.dispatchEvent(new CustomEvent("ots:notification", { detail: notif }));
}

export function useNotifications(userId?: string) {
  const [notifications, setNotifications] = useState<NotificationBannerItem[]>([]);
  const addNotification = useCallback((item: Partial<NotificationBannerItem> & { title: string; message: string }) => {
    const newNotif: NotificationBannerItem = {
      id: item.id || `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      title: item.title,
      message: item.message,
      status: item.status || "info",
      thumbnail: item.thumbnail,
      url: item.url,
      timestamp: item.timestamp || new Date(),
    };

    // Add to active banners (limited to recent)
    setNotifications((prev) => {
      // If already present with same id, replace it
      if (prev.some((n) => n.id === newNotif.id)) {
        return prev.map((n) => (n.id === newNotif.id ? newNotif : n));
      }
      return [newNotif, ...prev].slice(0, 5);
    });

  }, []);

  // Listen to in-app custom event
  useEffect(() => {
    const handleCustomEvent = (e: Event) => {
      const customEvent = e as CustomEvent<NotificationBannerItem>;
      if (customEvent.detail) {
        addNotification(customEvent.detail);
      }
    };

    window.addEventListener("ots:notification", handleCustomEvent);
    return () => {
      window.removeEventListener("ots:notification", handleCustomEvent);
    };
  }, [addNotification]);

  // Connect to FastAPI SSE endpoint if configured
  useEffect(() => {
    const targetUrl = getTargetBackendUrl();
    if (!targetUrl || !userId) return;

    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource(`${targetUrl}/api/sse/${userId}`);

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          const eventType = data.type;
          const eventData = data.event || null;

          if (eventType === "Notification" && eventData) {
            addNotification({
              id: eventData.id || `sse-${Date.now()}`,
              title: eventData.title || "System Alert",
              message: eventData.message || "",
              url: eventData.url || "",
              status: eventData.status || "info",
            });
          } else if (eventType === "STATUS_CHANGE" && eventData) {
            window.dispatchEvent(new CustomEvent("ots:progress", { detail: eventData }));
            addNotification({
              id: eventData.local_id || `sse-status-${Date.now()}`,
              title: eventData.name || "Download Update",
              message: `Status: ${eventData.item_status || "Updated"}`,
              status: eventData.item_status || "Downloading",
              thumbnail: eventData.thumbnail || "",
              url: eventData.url || "",
            });
          } else if (eventType === "COOLDOWN_UPDATE" && eventData) {
            window.dispatchEvent(new CustomEvent("ots:cooldown", { detail: eventData }));
          }
        } catch (error) {
          console.error("Failed to parse SSE notification:", error);
        }
      };

      eventSource.onerror = () => {
        // Handled silently - EventSource will reconnect automatically
      };
    } catch {
      // Fallback
    }

    return () => {
      if (eventSource) {
        eventSource.close();
      }
    };
  }, [userId, addNotification]);

  const dismissNotification = useCallback((id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  return {
    notifications,
    addNotification,
    dismissNotification,
  };
}
