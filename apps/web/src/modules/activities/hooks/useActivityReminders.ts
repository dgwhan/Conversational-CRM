import { useState, useEffect, useCallback } from 'react';
import { apiClient, type ActivityItem } from '../../../lib/api-client/index.js';
import { notify } from '../../../components/feedback/toastEmitter.js';
import { isSameLocalDate } from '../../calendar/utils/dateTimeUtils.js';
import { playScheduleReminderSound } from '../../realtime/audioNotification.js';

/**
 * Phát âm thanh chuông nhắc lịch biểu (dùng chung AudioContext đã mở khóa của toàn hệ thống)
 */
export function playChimeSound(force = true) {
  playScheduleReminderSound({ force });
}

export function useActivityReminders(workspaceId?: string) {
  const [dueActivities, setDueActivities] = useState<ActivityItem[]>([]);
  const [todayTasksCount, setTodayTasksCount] = useState<number>(0);

  // Xin quyền Browser Notification một cách thân thiện
  const requestBrowserPermission = useCallback(async () => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'granted') {
        notify.info('Thông báo trình duyệt đã được bật.', 'Nhắc việc Lịch biểu');
        return;
      }
      if (Notification.permission === 'default') {
        try {
          const result = await Notification.requestPermission();
          if (result === 'granted') {
            notify.success('Đã bật thông báo nhắc việc trên trình duyệt.', 'Nhắc việc Lịch biểu');
          }
        } catch {}
      } else {
        notify.warning('Trình duyệt đang chặn thông báo. Vui lòng cho phép trong cài đặt trình duyệt.', 'Nhắc việc Lịch biểu');
      }
    }
  }, []);

  /**
   * Tải danh sách nhiệm vụ đến hạn cho trang Lịch biểu.
   * Việc phát thông báo nhắc lịch (toast, chuông, Notification Center, Browser Notification)
   * được xử lý tập trung từ backend scheduler qua kênh realtime toàn cục.
   */
  const checkReminders = useCallback(async () => {
    try {
      const items = await apiClient.getDueReminders(workspaceId);
      setDueActivities(items);

      // Tính số nhiệm vụ hôm nay theo giờ địa phương
      const count = items.filter((a) => {
        const time = a.dueAt || a.scheduledAt;
        return isSameLocalDate(time, new Date()) && a.status === 'PENDING';
      }).length;
      setTodayTasksCount(count);
    } catch {}
  }, [workspaceId]);

  useEffect(() => {
    checkReminders();
    const interval = setInterval(checkReminders, 45000);
    return () => clearInterval(interval);
  }, [checkReminders]);

  return {
    dueActivities,
    todayTasksCount,
    checkReminders,
    requestBrowserPermission,
    playChimeSound,
  };
}
