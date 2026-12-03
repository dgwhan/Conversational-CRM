import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import type { StaffPresenceStatus, ChannelType, MessageAttachment } from '../inbox/types.js';
import {
  playTingTingSound,
  playUrgentAlertSound,
  playScheduleReminderSound,
  isSoundEnabled,
  setSoundEnabled,
} from './audioNotification.js';
import { notify } from '../../components/feedback/toastEmitter.js';
import { apiClient } from '../../lib/api-client/index.js';
import { useUserRole } from '../auth/index.js';

export interface InboundMessageEventData {
  id: string;
  conversationId: string;
  channel: ChannelType;
  direction: 'INBOUND' | 'OUTBOUND';
  content: string;
  senderName: string;
  senderAvatar?: string;
  customerPhone?: string;
  customerEmail?: string;
  attachments?: MessageAttachment[];
  sentAt: string;
}

export interface StaffPresenceData {
  staffId: string;
  name: string;
  avatar: string;
  role: string;
  status: StaffPresenceStatus;
  updatedAt: string;
}

export interface PipelineChangeEventData {
  customerId: string;
  customerName: string;
  newStage: string;
  previousStage: string;
  updatedBy: string;
  phone?: string;
  email?: string;
  avatarUrl?: string;
  channel?: ChannelType;
  channelAccountName?: string;
  estimatedValue?: number;
  interestCourses?: string[];
  tags?: string[];
  conversationId?: string;
}

export interface RealtimeContextValue {
  connectionStatus: 'CONNECTED' | 'CONNECTING' | 'DISCONNECTED';
  staffPresences: Record<string, StaffPresenceData>;
  myPresence: StaffPresenceStatus;
  unreadCount: number;
  setUnreadCount: React.Dispatch<React.SetStateAction<number>>;
  soundActive: boolean;
  setSoundActive: (active: boolean) => void;
  updateMyPresence: (status: StaffPresenceStatus) => Promise<void>;
  simulateIncomingMessage: (channel?: 'FACEBOOK' | 'ZALO', content?: string) => Promise<void>;
  onNewMessage: (listener: (msg: InboundMessageEventData) => void) => () => void;
  onPipelineChange: (listener: (evt: PipelineChangeEventData) => void) => () => void;
  onNotification: (listener: (notification: any) => void) => () => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export const RealtimeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { staffId, ownerId, staffName, isAuthenticated } = useUserRole();
  const currentStaffId = staffId || 'staff-me';
  const currentUserIdRef = useRef<string | undefined>(staffId || ownerId || undefined);
  useEffect(() => {
    currentUserIdRef.current = staffId || ownerId || undefined;
  }, [staffId, ownerId]);
  // Tăng mỗi khi đổi workspace để mở lại kết nối realtime (ticket gắn với đúng một workspace)
  const [workspaceEpoch, setWorkspaceEpoch] = useState(0);
  useEffect(() => apiClient.onWorkspaceChanged(() => setWorkspaceEpoch((n) => n + 1)), []);
  const activeWorkspaceId = apiClient.getActiveWorkspaceId();
  const currentStaffName = staffName ? `${staffName} (Bạn)` : 'Bạn';

  const [connectionStatus, setConnectionStatus] = useState<'CONNECTED' | 'CONNECTING' | 'DISCONNECTED'>('CONNECTING');
  const [staffPresences, setStaffPresences] = useState<Record<string, StaffPresenceData>>(() => {
    if (!currentStaffId || currentStaffId === 'staff-me') return {};
    return {
      [currentStaffId]: {
        staffId: currentStaffId,
        name: currentStaffName,
        avatar: staffName ? staffName.slice(0, 2).toUpperCase() : 'ME',
        role: 'Tư vấn viên',
        status: 'ONLINE',
        updatedAt: new Date().toISOString(),
      },
    };
  });
  const [myPresence, setMyPresence] = useState<StaffPresenceStatus>('ONLINE');
  const [soundActive, setSoundActiveState] = useState<boolean>(isSoundEnabled());
  const [unreadCount, setUnreadCount] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    try {
      const savedCount = sessionStorage.getItem('crm_unread_messages_count') || localStorage.getItem('crm_unread_messages_count');
      if (savedCount !== null) {
        const val = parseInt(savedCount, 10);
        if (!isNaN(val) && val > 0) return val;
      }
    } catch {}
    return 0;
  });

  useEffect(() => {
    try {
      sessionStorage.setItem('crm_unread_messages_count', String(unreadCount));
      localStorage.removeItem('crm_unread_messages_count');
    } catch {}
  }, [unreadCount]);

  const messageListenersRef = useRef<Set<(msg: InboundMessageEventData) => void>>(new Set());
  const pipelineListenersRef = useRef<Set<(evt: PipelineChangeEventData) => void>>(new Set());
  const notificationListenersRef = useRef<Set<(notification: any) => void>>(new Set());
  const eventSourceRef = useRef<EventSource | null>(null);
  const webSocketRef = useRef<WebSocket | null>(null);

  const setSoundActive = (active: boolean) => {
    setSoundEnabled(active);
    setSoundActiveState(active);
    notify.info(
      active ? 'Đã bật chuông thông báo (Ting ting).' : 'Đã tắt chuông thông báo.',
      'Cài đặt Âm thanh'
    );
  };

  // Đăng ký listener tin nhắn mới
  const onNewMessage = useCallback((listener: (msg: InboundMessageEventData) => void) => {
    messageListenersRef.current.add(listener);
    return () => {
      messageListenersRef.current.delete(listener);
    };
  }, []);

  // Đăng ký listener cập nhật phễu Kanban
  const onPipelineChange = useCallback((listener: (evt: PipelineChangeEventData) => void) => {
    pipelineListenersRef.current.add(listener);
    return () => {
      pipelineListenersRef.current.delete(listener);
    };
  }, []);

  // Đăng ký listener thông báo hệ thống / kênh
  const onNotification = useCallback((listener: (notification: any) => void) => {
    notificationListenersRef.current.add(listener);
    return () => {
      notificationListenersRef.current.delete(listener);
    };
  }, []);

  // Kích hoạt xử lý khi nhận tin nhắn mới
  const handleIncomingMessage = useCallback((msg: InboundMessageEventData) => {
    // 1. Phát chuông Ting ting nếu là tin nhắn đến (INBOUND)
    const isOutbound = String(msg.direction || '').toUpperCase() === 'OUTBOUND';
    if (!isOutbound) {
      playTingTingSound();
      setUnreadCount((prev) => prev + 1);
    }

    // 2. Bắn thông báo Toast
    const title = msg.direction === 'OUTBOUND' ? '📤 Tin nhắn Page đã gửi' : '💬 Tin nhắn mới thời gian thực';
    notify.info(
      `[${msg.channel}] ${msg.senderName}: "${msg.content}"`,
      title
    );

    // 3. Gọi các listeners (UnifiedInbox / ChatWindow)
    messageListenersRef.current.forEach((listener) => {
      try {
        listener(msg);
      } catch (e) {
        console.error('Error in message listener', e);
      }
    });
  }, []);

  // Cập nhật trạng thái trực tuyến của chính mình
  const updateMyPresence = async (status: StaffPresenceStatus) => {
    setMyPresence(status);
    setStaffPresences((prev) => ({
      ...prev,
      [currentStaffId]: {
        ...(prev[currentStaffId] || {
          staffId: currentStaffId,
          name: currentStaffName,
          avatar: staffName ? staffName.slice(0, 2).toUpperCase() : 'ME',
          role: 'Tư vấn viên',
        }),
        status,
        updatedAt: new Date().toISOString(),
      },
    }));

    try {
      await apiClient.post('/realtime/presence', {
        staffId: currentStaffId,
        status,
        name: currentStaffName,
      }, { skipToast: true });
    } catch {
      // Backend offline thì duy trì cục bộ
    }

    const labelMap: Record<StaffPresenceStatus, string> = {
      ONLINE: 'Trực tuyến (Online)',
      AWAY: 'Vắng mặt (Away)',
      BUSY: 'Đang bận (Busy)',
    };
    notify.success(`Đã đổi trạng thái sang "${labelMap[status]}".`, 'Trạng thái nhân viên');
  };

  // Giả lập tin nhắn đến để kiểm tra Realtime
  const simulateIncomingMessage = async (channel: 'FACEBOOK' | 'ZALO' = 'FACEBOOK', content?: string) => {
    const text = content || 'Tin nhắn thử nghiệm từ khách hàng';
    const sender = `Khách hàng (${channel})`;
    const conversationId = `conv-${Date.now()}`;

    try {
      // Thử gọi Backend nếu có
      await apiClient.post('/realtime/simulate-inbound', {
        channel,
        conversationId,
        senderName: sender,
        content: text,
      }, { skipToast: true });
    } catch {
      // Fallback cục bộ nếu backend chưa chạy
      handleIncomingMessage({
        id: `msg-sim-${Date.now()}`,
        conversationId,
        channel,
        direction: 'INBOUND',
        content: text,
        senderName: sender,
        sentAt: 'Vừa xong',
      });
    }
  };

  // Khởi tạo realtime chỉ sau khi người dùng có workspace đang hoạt động
  useEffect(() => {
    if (!isAuthenticated || !activeWorkspaceId) {
      setConnectionStatus('DISCONNECTED');
      return;
    }

    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
    let isMounted = true;
    let retryDelay = 5000;

    const handlePayload = (type: string, data: any) => {
      if (type === 'message:received') {
        handleIncomingMessage(data);
      } else if (type === 'presence:updated') {
        if (data?.staffId) {
          setStaffPresences((prev) => ({
            ...prev,
            [data.staffId]: data,
          }));
          if (data.staffId === currentStaffId) {
            setMyPresence(data.status);
          }
        }
      } else if (type === 'pipeline:updated') {
        pipelineListenersRef.current.forEach((l) => l(data));
      } else if (type === 'notification:new') {
        const notif = data?.notification || data;
        const currentUserId = currentUserIdRef.current;
        // Bỏ qua thông báo riêng tư dành cho người dùng khác
        if (notif?.userId && currentUserId && notif.userId !== currentUserId) {
          return;
        }
        if (notif?.type === 'TASK_REMINDER' && notif?.metadata?.isDueReminder) {
          const isUrgent = notif?.severity === 'URGENT' || notif?.severity === 'CRITICAL';
          playScheduleReminderSound({ urgent: isUrgent });
          const message = notif.content ? `${notif.title} — ${notif.content}` : notif.title;
          if (isUrgent) {
            notify.warning(message, 'Nhắc việc Lịch biểu (Khẩn cấp)');
          } else {
            notify.info(message, 'Nhắc việc Lịch biểu');
          }
          if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
            try {
              new Notification(notif.title || 'Nhắc việc CUSC CRM', {
                body: notif.content || '',
                icon: '/favicon.svg',
              });
            } catch {}
          }
        } else if (notif?.severity === 'URGENT' || notif?.severity === 'CRITICAL') {
          playUrgentAlertSound();
          notify.error(`[${notif.severity}] ${notif.title}: ${notif.content}`, 'Cảnh báo hệ thống');
        } else if (notif?.severity === 'WARNING') {
          notify.warning(`${notif.title}: ${notif.content}`, 'Thông báo');
        }
        notificationListenersRef.current.forEach((l) => {
          try {
            l(notif);
          } catch (e) {
            console.error('Error in notification listener', e);
          }
        });
      }
    };

    // EventSource / WebSocket của trình duyệt không gửi được header Authorization, nên đổi Access Token
    // lấy ticket dùng 1 lần (sống 60 giây) rồi truyền qua ?ticket=. Mỗi lần (kết nối lại) đều xin ticket mới.
    const fetchRealtimeTicket = async (): Promise<string | null> => {
      try {
        const res = await apiClient.post<{ data?: { ticket?: string } }>('/realtime/ticket', undefined, {
          skipToast: true,
        });
        return res?.data?.ticket ?? null;
      } catch {
        return null;
      }
    };

    const scheduleReconnect = () => {
      if (!isMounted) return;
      setConnectionStatus('DISCONNECTED');
      retryDelay = Math.min(Math.round(retryDelay * 1.5), 30000);
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      reconnectTimeout = setTimeout(() => {
        if (isMounted) {
          setConnectionStatus('CONNECTING');
          connect();
        }
      }, retryDelay);
    };

    const connectSSE = async () => {
      if (typeof window === 'undefined' || !isMounted) return;

      const ticket = await fetchRealtimeTicket();
      if (!isMounted) return;
      if (!ticket) {
        scheduleReconnect();
        return;
      }

      const baseUrl = apiClient.getBaseUrl();
      const sseUrl = `${baseUrl}/realtime/stream?ticket=${encodeURIComponent(ticket)}`;

      try {
        if (eventSourceRef.current) {
          eventSourceRef.current.close();
        }

        const es = new EventSource(sseUrl);
        eventSourceRef.current = es;

        es.onopen = () => {
          if (!isMounted) return;
          retryDelay = 5000;
          setConnectionStatus('CONNECTED');
        };

        es.addEventListener('message:received', (event: MessageEvent) => {
          try {
            const parsed = JSON.parse(event.data);
            handlePayload('message:received', parsed.data || parsed);
          } catch (e) {
            console.error('Failed to parse realtime message:', e);
          }
        });

        es.addEventListener('presence:updated', (event: MessageEvent) => {
          try {
            const parsed = JSON.parse(event.data);
            handlePayload('presence:updated', parsed.data || parsed);
          } catch (e) {
            console.error('Failed to parse presence update:', e);
          }
        });

        es.addEventListener('pipeline:updated', (event: MessageEvent) => {
          try {
            const parsed = JSON.parse(event.data);
            handlePayload('pipeline:updated', parsed.data || parsed);
          } catch (e) {
            console.error('Failed to parse pipeline update:', e);
          }
        });

        es.addEventListener('notification:new', (event: MessageEvent) => {
          try {
            const parsed = JSON.parse(event.data);
            handlePayload('notification:new', parsed.data || parsed);
          } catch (e) {
            console.error('Failed to parse notification update:', e);
          }
        });

        es.onerror = () => {
          if (!isMounted) return;
          setConnectionStatus('DISCONNECTED');
          es.close();

          retryDelay = Math.min(Math.round(retryDelay * 1.5), 30000);
          reconnectTimeout = setTimeout(() => {
            if (isMounted) {
              setConnectionStatus('CONNECTING');
              connect();
            }
          }, retryDelay);
        };
      } catch {
        setConnectionStatus('DISCONNECTED');
      }
    };

    const safeCloseWebSocket = (ws: WebSocket | null) => {
      if (!ws) return;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      } else if (ws.readyState === WebSocket.CONNECTING) {
        ws.onopen = () => {
          try { ws.close(); } catch {}
        };
      }
    };

    let wsFailures = 0;

    const connectWebSocket = async () => {
      if (typeof window === 'undefined' || !isMounted) return;

      const ticket = await fetchRealtimeTicket();
      if (!isMounted) return;
      if (!ticket) {
        scheduleReconnect();
        return;
      }

      try {
        if (webSocketRef.current) {
          safeCloseWebSocket(webSocketRef.current);
          webSocketRef.current = null;
        }

        const explicitWsUrl = (import.meta.env.VITE_WS_URL as string)?.trim();
        let wsUrl = explicitWsUrl || '';
        if (!wsUrl) {
          const baseUrl = apiClient.getBaseUrl();
          if (baseUrl.startsWith('http')) {
            const urlObj = new URL(baseUrl);
            const proto = urlObj.protocol === 'https:' ? 'wss:' : 'ws:';
            const pathname = urlObj.pathname.replace(/\/+$/, '');
            const wsPath = pathname.endsWith('/api') ? `${pathname}/realtime/ws` : `${pathname}/api/realtime/ws`;
            wsUrl = `${proto}//${urlObj.host}${wsPath}`;
          } else {
            const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            wsUrl = `${proto}//${window.location.host}/api/realtime/ws`;
          }
        }

        const wsSeparator = wsUrl.includes('?') ? '&' : '?';
        const ws = new WebSocket(`${wsUrl}${wsSeparator}ticket=${encodeURIComponent(ticket)}`);
        webSocketRef.current = ws;
        let pingInterval: ReturnType<typeof setInterval> | null = null;

        ws.onopen = () => {
          if (!isMounted) return;
          wsFailures = 0;
          retryDelay = 2000;
          setConnectionStatus('CONNECTED');
          // Giữ kết nối liên tục bằng heartbeat ping mỗi 15 giây
          pingInterval = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'ping' }));
              } catch {}
            }
          }, 15000);
        };

        ws.onmessage = (event) => {
          try {
            const parsed = JSON.parse(event.data);
            if (parsed.type === 'pong' || parsed.type === 'heartbeat') return;
            handlePayload(parsed.type, parsed.data || parsed);
          } catch (e) {
            console.error('Failed to parse WebSocket message:', e);
          }
        };

        const handleDisconnect = () => {
          if (pingInterval) clearInterval(pingInterval);
          if (!isMounted) return;
          wsFailures++;
          // Nếu WebSocket liên tục thất bại (như khi deploy trên Vercel không hỗ trợ WS), tự động chuyển sang SSE stream
          if (wsFailures >= 2) {
            void connectSSE();
            return;
          }
          setConnectionStatus('CONNECTING');
          retryDelay = Math.min(Math.round(retryDelay * 1.5), 10000);
          if (reconnectTimeout) clearTimeout(reconnectTimeout);
          reconnectTimeout = setTimeout(() => {
            if (isMounted) {
              connect();
            }
          }, retryDelay);
        };

        ws.onerror = handleDisconnect;
        ws.onclose = handleDisconnect;
      } catch {
        void connectSSE();
      }
    };

    const connect = () => {
      if (typeof WebSocket !== 'undefined') {
        void connectWebSocket();
      } else {
        void connectSSE();
      }
    };

    connect();

    return () => {
      isMounted = false;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (webSocketRef.current) {
        safeCloseWebSocket(webSocketRef.current);
        webSocketRef.current = null;
      }
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
    };
  }, [activeWorkspaceId, handleIncomingMessage, isAuthenticated, workspaceEpoch]);

  return (
    <RealtimeContext.Provider
      value={{
        connectionStatus,
        staffPresences,
        myPresence,
        unreadCount,
        setUnreadCount,
        soundActive,
        setSoundActive,
        updateMyPresence,
        simulateIncomingMessage,
        onNewMessage,
        onPipelineChange,
        onNotification,
      }}
    >
      {children}
    </RealtimeContext.Provider>
  );
};

export const useRealtime = (): RealtimeContextValue => {
  const context = useContext(RealtimeContext);
  if (!context) {
    throw new Error('useRealtime must be used within a RealtimeProvider');
  }
  return context;
};
