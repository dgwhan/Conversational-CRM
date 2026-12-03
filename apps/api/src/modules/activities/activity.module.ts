import { Module } from '@nestjs/common';
import { ActivityController } from './activity.controller.js';
import { ActivityService } from './activity.service.js';
import { ActivityReminderSchedulerService } from './activity-reminder-scheduler.service.js';
import { PrismaModule } from '../../platform/database/prisma.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { NotificationModule } from '../notification/notification.module.js';

@Module({
    imports: [PrismaModule, RealtimeModule, NotificationModule],
    controllers: [ActivityController],
    providers: [ActivityService, ActivityReminderSchedulerService],
    exports: [ActivityService],
})
export class ActivityModule { }
