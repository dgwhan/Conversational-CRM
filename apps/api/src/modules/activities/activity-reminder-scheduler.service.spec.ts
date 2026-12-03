import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotificationSeverity, NotificationType } from '@prisma/client';
import { ActivityReminderSchedulerService } from './activity-reminder-scheduler.service.js';
import { ActivityStatusEnum, ActivityTypeEnum } from './dto/activity.dto.js';

describe('ActivityReminderSchedulerService', () => {
  const workspaceId = '11111111-1111-4111-8111-111111111111';
  const activityId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';

  let prismaMock: {
    activity: {
      findMany: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };
  let notificationServiceMock: {
    create: ReturnType<typeof vi.fn>;
  };
  let scheduler: ActivityReminderSchedulerService;

  beforeEach(() => {
    prismaMock = {
      activity: {
        findMany: vi.fn(),
        updateMany: vi.fn(),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    notificationServiceMock = {
      create: vi.fn().mockResolvedValue({ id: 'notif-1' }),
    };

    scheduler = new ActivityReminderSchedulerService(
      prismaMock as any,
      notificationServiceMock as any,
    );
  });

  it('creates a persisted TASK_REMINDER notification with /calendar actionUrl and marks isReminderSent=true', async () => {
    const now = new Date('2026-12-03T02:00:00.000Z');
    const scheduledAt = new Date('2026-12-03T02:10:00.000Z'); // 09:10 Asia/Ho_Chi_Minh

    prismaMock.activity.findMany.mockResolvedValue([
      {
        id: activityId,
        workspaceId,
        customerId: 'cust-1',
        type: ActivityTypeEnum.MEETING,
        title: 'Hẹn test đầu vào',
        description: 'Phòng máy 01',
        priority: 'HIGH',
        status: ActivityStatusEnum.PENDING,
        assignedTo: 'Tư vấn viên A',
        scheduledAt,
        dueAt: null,
        reminderAt: new Date('2026-12-03T01:55:00.000Z'),
        customer: { id: 'cust-1', fullName: 'Nguyễn Văn A', phone: '0901234567' },
        assignedMember: { userId },
      },
    ]);
    prismaMock.activity.updateMany.mockResolvedValue({ count: 1 });

    const sentCount = await scheduler.processDueReminders(now);

    expect(sentCount).toBe(1);
    expect(prismaMock.activity.updateMany).toHaveBeenCalledWith({
      where: {
        id: activityId,
        status: ActivityStatusEnum.PENDING,
        isReminderSent: false,
      },
      data: { isReminderSent: true },
    });
    expect(notificationServiceMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        userId,
        type: NotificationType.TASK_REMINDER,
        severity: NotificationSeverity.WARNING,
        actionUrl: '/calendar',
        title: expect.stringContaining('Lịch hẹn lúc'),
        content: expect.stringContaining('Nguyễn Văn A'),
        metadata: expect.objectContaining({
          activityId,
          isDueReminder: true,
        }),
      }),
    );
  });

  it('skips creating notification when another worker already claimed the activity', async () => {
    prismaMock.activity.findMany.mockResolvedValue([
      {
        id: activityId,
        workspaceId,
        type: ActivityTypeEnum.TASK,
        title: 'Gọi lại ứng viên',
        priority: 'MEDIUM',
        status: ActivityStatusEnum.PENDING,
        scheduledAt: new Date(),
        dueAt: null,
        reminderAt: new Date(),
        customer: null,
        assignedMember: null,
      },
    ]);
    prismaMock.activity.updateMany.mockResolvedValue({ count: 0 });

    const sentCount = await scheduler.processDueReminders(new Date());

    expect(sentCount).toBe(0);
    expect(notificationServiceMock.create).not.toHaveBeenCalled();
  });

  it('reverts isReminderSent to false if notification creation fails so it retries on next tick', async () => {
    prismaMock.activity.findMany.mockResolvedValue([
      {
        id: activityId,
        workspaceId,
        type: ActivityTypeEnum.TASK,
        title: 'Nhắc việc gấp',
        priority: 'URGENT',
        status: ActivityStatusEnum.PENDING,
        scheduledAt: new Date(),
        dueAt: null,
        reminderAt: new Date(),
        customer: null,
        assignedMember: null,
      },
    ]);
    prismaMock.activity.updateMany.mockResolvedValue({ count: 1 });
    notificationServiceMock.create.mockRejectedValueOnce(new Error('DB transient error'));

    const sentCount = await scheduler.processDueReminders(new Date());

    expect(sentCount).toBe(0);
    expect(prismaMock.activity.update).toHaveBeenCalledWith({
      where: { id: activityId },
      data: { isReminderSent: false },
    });
  });
});
