import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { NotificationSeverity, NotificationType } from '@prisma/client';
import { PrismaService } from '../../platform/database/prisma.service.js';
import { DistributedLockService } from '../../platform/redis/distributed-lock.service.js';
import { NotificationService } from '../notification/notification.service.js';
import { ActivityStatusEnum, ActivityTypeEnum } from './dto/activity.dto.js';

/** Khoảng thời gian nhắc trước mặc định khi hoạt động không đặt reminderAt riêng (15 phút). */
const DEFAULT_LEAD_TIME_MS = 15 * 60 * 1000;
/** Khóa distributed lock cho cron nhắc việc (25 giây < chu kỳ 30 giây). */
const REMINDER_LOCK_TTL_MS = 25 * 1000;

@Injectable()
export class ActivityReminderSchedulerService {
  private readonly logger = new Logger(ActivityReminderSchedulerService.name);
  private isRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
    @Optional() private readonly locks?: DistributedLockService,
  ) {}

  /**
   * Kiểm tra định kỳ mỗi 30 giây để phát hiện các lịch biểu / công việc đến hạn nhắc nhở,
   * lưu vào bảng notifications và phát realtime tới toàn bộ người dùng đang mở ứng dụng.
   */
  @Cron(CronExpression.EVERY_30_SECONDS, {
    name: 'activity-due-reminders',
  })
  async handleDueReminders(): Promise<void> {
    if (this.locks) {
      await this.locks.runExclusive('cron:activity-due-reminders', REMINDER_LOCK_TTL_MS, async () => {
        await this.processDueReminders();
        return true;
      });
      return;
    }
    await this.processDueReminders();
  }

  /**
   * Quét các hoạt động PENDING chưa gửi nhắc nhở (`isReminderSent = false`) đã đến hạn,
   * đánh dấu đã gửi và tạo Notification (type = TASK_REMINDER) kèm realtime broadcast.
   */
  async processDueReminders(now: Date = new Date()): Promise<number> {
    if (this.isRunning) {
      return 0;
    }

    this.isRunning = true;
    let sentCount = 0;

    try {
      const soonThreshold = new Date(now.getTime() + DEFAULT_LEAD_TIME_MS);

      const dueActivities = await this.prisma.activity.findMany({
        where: {
          status: ActivityStatusEnum.PENDING,
          isReminderSent: false,
          OR: [
            { reminderAt: { lte: now } },
            {
              reminderAt: null,
              OR: [
                { scheduledAt: { lte: soonThreshold } },
                { dueAt: { lte: soonThreshold } },
              ],
            },
          ],
        },
        include: {
          customer: {
            select: {
              id: true,
              fullName: true,
              phone: true,
            },
          },
          assignedMember: {
            select: {
              userId: true,
            },
          },
        },
        orderBy: [
          { reminderAt: 'asc' },
          { scheduledAt: 'asc' },
          { dueAt: 'asc' },
        ],
        take: 50,
      });

      for (const activity of dueActivities) {
        // Đánh dấu nguyên tử để tránh gửi trùng khi chạy nhiều instance hoặc chu kỳ chồng lấn
        const claimed = await this.prisma.activity.updateMany({
          where: {
            id: activity.id,
            status: ActivityStatusEnum.PENDING,
            isReminderSent: false,
          },
          data: {
            isReminderSent: true,
          },
        });

        if (claimed.count === 0) {
          continue;
        }

        const label =
          activity.type === ActivityTypeEnum.CALL
            ? 'Nhắc gọi điện'
            : activity.type === ActivityTypeEnum.MEETING
              ? 'Lịch hẹn'
              : 'Công việc đến hạn';

        const targetDate = activity.scheduledAt || activity.dueAt || activity.reminderAt;
        const timeStr = targetDate
          ? new Date(targetDate).toLocaleTimeString('vi-VN', {
              hour: '2-digit',
              minute: '2-digit',
              timeZone: 'Asia/Ho_Chi_Minh',
            })
          : 'Ngay bây giờ';

        const title = `[${label} lúc ${timeStr}] ${activity.title}`.slice(0, 255);
        const contentParts: string[] = [];
        if (activity.customer?.fullName) {
          contentParts.push(`Ứng viên: ${activity.customer.fullName}`);
        }
        if (activity.assignedTo) {
          contentParts.push(`Phụ trách: ${activity.assignedTo}`);
        }
        if (activity.description) {
          contentParts.push(activity.description);
        }
        const content = contentParts.length > 0 ? contentParts.join(' • ') : activity.title;

        try {
          await this.notificationService.create({
            workspaceId: activity.workspaceId,
            userId: activity.assignedMember?.userId || undefined,
            type: NotificationType.TASK_REMINDER,
            severity:
              activity.priority === 'URGENT'
                ? NotificationSeverity.URGENT
                : NotificationSeverity.WARNING,
            title,
            content,
            actionUrl: '/calendar',
            metadata: {
              activityId: activity.id,
              customerId: activity.customerId,
              activityType: activity.type,
              isDueReminder: true,
              scheduledAt: activity.scheduledAt ? activity.scheduledAt.toISOString() : null,
              dueAt: activity.dueAt ? activity.dueAt.toISOString() : null,
            },
          });
          sentCount++;
        } catch (err) {
          this.logger.warn(
            `Không thể tạo thông báo nhắc lịch cho activity ${activity.id}: ${(err as Error).message}`,
          );
          // Khôi phục cờ để thử lại ở chu kỳ sau
          await this.prisma.activity
            .update({
              where: { id: activity.id },
              data: { isReminderSent: false },
            })
            .catch(() => {});
        }
      }
    } catch (err) {
      this.logger.error(`Lỗi khi xử lý nhắc nhở lịch biểu: ${(err as Error).message}`);
    } finally {
      this.isRunning = false;
    }

    return sentCount;
  }
}
