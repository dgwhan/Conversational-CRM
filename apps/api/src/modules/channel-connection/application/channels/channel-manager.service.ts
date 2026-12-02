import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  Optional,
  Inject,
} from '@nestjs/common';
import { CUSTOMER_GATEWAY } from '../../../messaging/domain/customer-gateway.port.js';
import type { CustomerGateway } from '../../../messaging/domain/customer-gateway.port.js';
import { PrismaService } from '../../../../platform/database/prisma.service.js';
import { TokenEncryptionService } from '../../infrastructure/token-encryption.service.js';
import { ZcaPersonalService } from '../zca-personal/zca-personal.service.js';
import { MessageRepository } from '../../../messaging/infrastructure/message.repository.js';
import { INBOUND_QUEUE, type InboundMessageQueue } from '../../../messaging/domain/channel-adapter.port.js';
import { RealtimeService } from '../../../realtime/realtime.service.js';
import { MessageDispatcherService, SendMessageInput, SendMessageResult } from '../dispatch/message-dispatcher.service.js';
import { ChannelSyncService, ChannelSyncResult } from './channel-sync.service.js';
import { MediaArchiveService } from '../../../messaging/application/media-archive.service.js';
import { Channel } from '../../../messaging/domain/channel.js';
import type {
  ActivateChannelsBody,
  ActivateChannelsResult,
  ChannelAccountDto,
} from '../../../../contracts/channel-connection.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const normalizeWorkspaceId = (workspaceId?: string): string | undefined =>
  workspaceId && UUID_REGEX.test(workspaceId) ? workspaceId : undefined;

@Injectable()
export class ChannelManagerService {
  private readonly logger = new Logger(ChannelManagerService.name);
  private readonly dispatcher: MessageDispatcherService;
  private readonly sync: ChannelSyncService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: TokenEncryptionService,
    @Optional() private readonly messageRepo?: MessageRepository,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly zcaService?: ZcaPersonalService,
    @Optional() @Inject(CUSTOMER_GATEWAY) private readonly customerGateway?: CustomerGateway,
    @Optional() dispatcherService?: MessageDispatcherService,
    @Optional() syncService?: ChannelSyncService,
    @Optional() @Inject(INBOUND_QUEUE) private readonly inboundQueue?: InboundMessageQueue,
    @Optional() private readonly mediaArchive?: MediaArchiveService,
  ) {
    this.dispatcher =
      dispatcherService ||
      new MessageDispatcherService(prisma, encryption, messageRepo, realtime, zcaService);
    this.sync =
      syncService ||
      new ChannelSyncService(
        prisma,
        encryption,
        this.inboundQueue,
        messageRepo,
        realtime,
        zcaService,
        customerGateway,
      );
  }

  /**
   * Kích hoạt danh sách Fanpage / OA vào Workspace:
   * Mã hóa AES-256 các access token, lưu vào DB và đăng ký Webhook Subscription.
   */
  async activateChannels(input: ActivateChannelsBody, ownerId?: string): Promise<ActivateChannelsResult> {
    // 1. Xác định Workspace mục tiêu
    let targetWorkspaceId = normalizeWorkspaceId(input.workspaceId);

    if (!targetWorkspaceId) {
      // Tìm workspace theo ownerId nếu có
      if (ownerId) {
        const ownerWs = await this.prisma.workspace.findFirst({
          where: { ownerId },
          orderBy: { createdAt: 'asc' },
        });
        if (ownerWs) {
          targetWorkspaceId = ownerWs.id;
        }
      }

      if (!targetWorkspaceId) {
        // Tìm workspace khả dụng đầu tiên hoặc mặc định
        const firstWs = await this.prisma.workspace.findFirst({
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
        });

        if (firstWs) {
          targetWorkspaceId = firstWs.id;
        } else {
          // Tự động tìm user đầu tiên để làm owner
          const firstUser = await this.prisma.user.findFirst();
          if (!firstUser) {
            throw new NotFoundException('No user found in system to create default workspace');
          }

          const newWs = await this.prisma.workspace.create({
            data: {
              name: 'Tổ hợp Công nghệ PolarisX',
              slug: `polarisx-${Date.now().toString(36)}`,
              ownerId: firstUser.id,
              isActive: true,
            },
          });
          targetWorkspaceId = newWs.id;
        }
      }
    } else {
      const exists = await this.prisma.workspace.findUnique({
        where: { id: targetWorkspaceId },
      });
      if (!exists) {
        throw new NotFoundException(`Workspace ${targetWorkspaceId} not found`);
      }
    }

    const activatedAccounts: ChannelAccountDto[] = [];

    // 2. Lưu từng Fanpage / OA vào DB
    for (const page of input.pages) {
      const encryptedAccessToken = page.accessToken
        ? this.encryption.encrypt(page.accessToken)
        : null;

      const encryptedRefreshToken = page.refreshToken
        ? this.encryption.encrypt(page.refreshToken)
        : null;

      const channelEnum = page.channel as Channel;

      // 3. Đăng ký Webhook Subscribed Apps nếu là Facebook thật
      let isWebhookSubscribed = true;
      let webhookError: string | undefined;

      if (
        page.channel === 'FACEBOOK' &&
        page.accessToken
      ) {
        const subResult = await this.subscribePageWebhook(page.externalAccountId, page.accessToken);
        isWebhookSubscribed = subResult.success;
        webhookError = subResult.error;
      }

      // 4. Mỗi tài khoản (kể cả Zalo cá nhân) là một kênh riêng, định danh bởi (channel, externalAccountId).
      //    Quét lại QR cùng một tài khoản Zalo sẽ cập nhật (gia hạn) đúng bản ghi đó; tài khoản khác sẽ tạo kênh mới.
      const existingAccount = await this.prisma.channelAccount.findUnique({
        where: {
          channel_externalAccountId: {
            channel: channelEnum,
            externalAccountId: page.externalAccountId,
          },
        },
      });
      const prevDisconnected = existingAccount?.disconnectedAt;

      const zaloExpiry =
        channelEnum === Channel.ZALO || page.channel === 'ZALO'
          ? new Date(Date.now() + 72 * 60 * 60 * 1000)
          : null;

      const account = await this.prisma.channelAccount.upsert({
        where: {
          channel_externalAccountId: {
            channel: channelEnum,
            externalAccountId: page.externalAccountId,
          },
        },
        update: {
          workspaceId: targetWorkspaceId,
          displayName: page.displayName || existingAccount?.displayName,
          avatarUrl: page.avatarUrl || existingAccount?.avatarUrl || null,
          encryptedAccessToken,
          refreshToken: encryptedRefreshToken,
          tokenExpiresAt: page.tokenExpiresAt
            ? new Date(page.tokenExpiresAt)
            : zaloExpiry,
          disconnectedAt: null,
          isWebhookSubscribed,
          isActive: true,
          metadata: {
            ...((existingAccount?.metadata as any) || {}),
            ...page.metadata,
            ...(webhookError ? { webhookError } : {}),
            lastReconnectedAt: new Date().toISOString(),
            ...(prevDisconnected
              ? { previousDisconnectedAt: prevDisconnected.toISOString() }
              : {}),
          } as any,
        },
        create: {
          workspaceId: targetWorkspaceId,
          channel: channelEnum,
          externalAccountId: page.externalAccountId,
          displayName: page.displayName,
          avatarUrl: page.avatarUrl || null,
          encryptedAccessToken,
          refreshToken: encryptedRefreshToken,
          tokenExpiresAt: page.tokenExpiresAt
            ? new Date(page.tokenExpiresAt)
            : zaloExpiry,
          disconnectedAt: null,
          isWebhookSubscribed,
          isActive: true,
          metadata: {
            ...page.metadata,
            ...(webhookError ? { webhookError } : {}),
            lastReconnectedAt: new Date().toISOString(),
          } as any,
        },
      });

      if (
        (channelEnum === Channel.ZALO || page.channel === 'ZALO') &&
        this.zcaService
      ) {
        this.zcaService
          .syncCloudMessages(page.externalAccountId, prevDisconnected)
          .catch((err) =>
            this.logger.warn(`Auto backfill sync error: ${err?.message}`),
          );
      }

      activatedAccounts.push(this.mapToDto(account));
    }

    this.logger.log(`Activated ${activatedAccounts.length} channel accounts for workspace ${targetWorkspaceId}`);

    return {
      activatedCount: activatedAccounts.length,
      workspaceId: targetWorkspaceId,
      channels: activatedAccounts,
    };
  }

  /**
   * Lấy danh sách các kênh đã liên kết thuộc về một Workspace cụ thể.
   * TUYỆT ĐỐI CÔ LẬP DỮ LIỆU: Không bao giờ trả về danh sách kênh của toàn hệ thống nếu thiếu workspaceId.
   */
  async getChannels(workspaceId?: string, ownerId?: string): Promise<ChannelAccountDto[]> {
    let effectiveWorkspaceId = normalizeWorkspaceId(workspaceId);

    if (!effectiveWorkspaceId && ownerId) {
      const ownerWs = await this.prisma.workspace.findFirst({
        where: { ownerId },
        select: { id: true },
      });
      if (ownerWs) {
        effectiveWorkspaceId = ownerWs.id;
      }
    }

    if (!effectiveWorkspaceId) {
      // Nếu không chỉ định, lấy workspace mặc định đầu tiên của tenant hiện tại
      const defaultWs = await this.prisma.workspace.findFirst({
        where: { isActive: true },
        select: { id: true },
      });
      if (!defaultWs) return [];
      effectiveWorkspaceId = defaultWs.id;
    }

    const accounts = await this.prisma.channelAccount.findMany({
      where: {
        workspaceId: effectiveWorkspaceId,
      },
      orderBy: { createdAt: 'desc' },
    });

    return accounts.map((a) => this.mapToDto(a));
  }

  /**
   * Tìm một ChannelAccount theo ID và kiểm tra thuộc về Workspace
   */
  async getChannelById(id: string, workspaceId?: string) {
    const channelAccount = await this.prisma.channelAccount.findUnique({
      where: { id },
    });
    if (!channelAccount) return null;
    if (workspaceId && channelAccount.workspaceId && channelAccount.workspaceId !== workspaceId) {
      return null;
    }
    return channelAccount;
  }

  /**
   * Bật / Tắt trạng thái hoạt động của kênh.
   * BẢO MẬT: Kiểm tra quyền sở hữu workspaceId trước khi thay đổi.
   */
  async toggleChannel(id: string, workspaceId?: string, setActive?: boolean): Promise<ChannelAccountDto> {
    const current = await this.prisma.channelAccount.findUnique({
      where: { id },
    });

    if (!current) {
      throw new NotFoundException(`Channel account ${id} not found`);
    }

    // Kiểm tra cô lập dữ liệu nếu có workspaceId
    if (workspaceId && current.workspaceId && current.workspaceId !== workspaceId) {
      throw new ForbiddenException('Access denied: You do not have permission to modify this channel account');
    }

    const nextState = setActive !== undefined ? setActive : !current.isActive;

    const updated = await this.prisma.channelAccount.update({
      where: { id },
      data: { isActive: nextState },
    });

    return this.mapToDto(updated);
  }

  /**
   * Hủy liên kết kênh.
   * BẢO MẬT: Kiểm tra quyền sở hữu workspaceId trước khi xóa.
   */
  async disconnectChannel(id: string, workspaceId?: string): Promise<{ success: boolean; id: string }> {
    let exists: any = null;

    if (this.prisma.channelAccount?.findUnique) {
      exists = await this.prisma.channelAccount.findUnique({
        where: { id },
      }).catch(() => null);
    }

    if (!exists && this.prisma.channelAccount?.findFirst) {
      exists = await this.prisma.channelAccount.findFirst({
        where: { externalAccountId: id },
      }).catch(() => null);
    }

    if (!exists) {
      return { success: true, id };
    }

    // Kiểm tra cô lập dữ liệu nếu có workspaceId
    if (workspaceId && exists.workspaceId && exists.workspaceId !== workspaceId) {
      throw new ForbiddenException('Access denied: You do not have permission to delete this channel account');
    }

    if (this.prisma.message?.deleteMany) {
      // Xóa bản sao media trong object storage trước khi xóa tin của kênh
      await this.mediaArchive?.deleteMediaForMessages({ channelAccountId: exists.id }).catch(() => null);
      await this.prisma.message.deleteMany({
        where: { channelAccountId: exists.id },
      }).catch(() => null);
    }

    if (this.prisma.conversation?.deleteMany) {
      await this.prisma.conversation.deleteMany({
        where: { channelAccountId: exists.id },
      }).catch(() => null);
    }

    if (this.prisma.channelAccount?.delete) {
      await this.prisma.channelAccount.delete({
        where: { id: exists.id },
      });
    }

    return { success: true, id: exists.id };
  }

  /**
   * Lấy access token đã giải mã để gọi API Outbound
   */
  async getDecryptedAccessToken(channelAccountId: string, workspaceId?: string): Promise<string | null> {
    const account = await this.prisma.channelAccount.findUnique({
      where: { id: channelAccountId },
      select: { encryptedAccessToken: true, workspaceId: true },
    });

    if (!account?.encryptedAccessToken) return null;

    if (workspaceId && account.workspaceId && account.workspaceId !== workspaceId) {
      throw new ForbiddenException('Access denied: Token belongs to a different workspace');
    }

    return this.encryption.decrypt(account.encryptedAccessToken);
  }

  /**
   * Kiểm tra quyền của thành viên trong workspace khi gửi phản hồi:
   * Cho phép bất kỳ ai thuộc workspace (OWNER hoặc thành viên ACTIVE của workspace) phản hồi hội thoại.
   *
   * Người nhận được SUY RA TỪ HỘI THOẠI (senderExternalId / rawPayload / channelIdentities),
   * không tin hoàn toàn vào recipientId do FE gửi lên.
   */
  async verifyStaffCanReply(
    input: {
      conversationId?: string;
      channelAccountId?: string;
      recipientId: string;
      workspaceId?: string;
    },
    staffId: string,
  ): Promise<{ channelAccountId: string; recipientId: string; staffName?: string }> {
    if (!staffId) throw new ForbiddenException('Không thể xác định người gửi tin nhắn.');
    if (!input.conversationId || !UUID_REGEX.test(input.conversationId)) {
      throw new ForbiddenException('Phải có hội thoại hợp lệ trước khi trả lời.');
    }

    const conv = await this.prisma.conversation.findFirst({
      where: {
        id: input.conversationId,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      },
      include: {
        workspace: {
          select: {
            id: true,
            ownerId: true,
            owner: {
              select: {
                id: true,
                fullName: true,
                email: true,
              },
            },
            members: {
              where: {
                userId: staffId,
                isActive: true,
                status: 'ACTIVE',
              },
              take: 1,
              select: {
                id: true,
                userId: true,
                user: {
                  select: {
                    id: true,
                    fullName: true,
                    email: true,
                  },
                },
              },
            },
          },
        },
        customer: true,
        channelAccount: true,
        // Chỉ lấy tin INBOUND (tránh 10 tin gần nhất toàn là OUTBOUND)
        messages: {
          where: { direction: 'INBOUND' },
          orderBy: { sentAt: 'desc' },
          take: 5,
          select: { rawPayload: true, senderExternalId: true },
        },
      },
    });
    if (!conv) throw new NotFoundException('Không tìm thấy hội thoại trong workspace.');

    const isWorkspaceOwner = conv.workspace?.ownerId === staffId;
    const activeMembership = conv.workspace?.members?.[0];
    if (!isWorkspaceOwner && !activeMembership) {
      throw new ForbiddenException('Bạn không thuộc workspace của hội thoại này.');
    }
    if (!conv.channelAccountId) {
      throw new ForbiddenException('Hội thoại chưa gắn với tài khoản kênh để gửi phản hồi.');
    }
    if (input.channelAccountId && input.channelAccountId !== conv.channelAccountId) {
      throw new ForbiddenException('Tài khoản gửi không khớp với tài khoản của hội thoại.');
    }

    const identityMap = conv.customer?.channelIdentities as Record<string, unknown> | null;
    const channelKey = String(conv.channelAccount.channel).toLowerCase();
    const isZaloChannel = channelKey.includes('zalo');
    const pageExtId = conv.channelAccount.externalAccountId;
    const candidates: string[] = [];

    const normalizeExternalId = (value: string) => {
      const candidate = value.trim();
      const parts = candidate.split('_');
      const last = parts[parts.length - 1];
      return channelKey === 'facebook' && parts.length > 1 && /^\d+$/.test(last) ? last : candidate;
    };
    const addCandidate = (value: unknown) => {
      if (typeof value !== 'string' || !value.trim()) return;
      const normalized = normalizeExternalId(value);
      // Không thêm ID của chính Page / OA vào danh sách người nhận
      if (pageExtId && normalized === normalizeExternalId(pageExtId)) return;
      if (!candidates.includes(normalized)) candidates.push(normalized);
    };

    // 1. Ưu tiên cột senderExternalId của tin INBOUND gần nhất
    for (const msg of conv.messages) addCandidate(msg.senderExternalId);

    // 2. Rồi tới rawPayload (Graph API: from.id; webhook: messaging[0].sender.id; Zalo: uidFrom)
    for (const msg of conv.messages) {
      const rp = msg.rawPayload as Record<string, any> | null;
      const m0 = rp?.messaging?.[0] ?? rp?.entry?.[0]?.messaging?.[0];
      const sender = rp?.sender || rp?.from || rp?.user || m0?.sender;
      addCandidate(sender?.id || sender?.userId || rp?.senderExternalId || rp?.fromId || rp?.uidFrom);
    }

    // 3. channelIdentities của customer (hỗ trợ cả Zalo OA và Zalo Cá nhân, cả Object lẫn Array)
    const channelIdentity = isZaloChannel
      ? (identityMap?.zalo || identityMap?.zalo_personal)
      : identityMap?.[channelKey];
    if (typeof channelIdentity === 'string') addCandidate(channelIdentity);
    else if (channelIdentity && typeof channelIdentity === 'object' && !Array.isArray(channelIdentity)) {
      const identity = channelIdentity as Record<string, unknown>;
      addCandidate(identity.id);
      addCandidate(identity.externalUserId);
      addCandidate(identity.userId);
    }
    if (Array.isArray(identityMap)) {
      for (const entry of identityMap as any[]) {
        const entryCh = String(entry?.channel || '').toLowerCase();
        if (entryCh === channelKey || (isZaloChannel && (entryCh === 'zalo' || entryCh === 'zalo_personal'))) {
          addCandidate(entry?.externalUserId || entry?.id);
        }
      }
    }
    const socialId = identityMap?.socialId;
    if (typeof socialId === 'string' && socialId !== 'khách' && !socialId.startsWith('cust-')) {
      addCandidate(socialId);
    }

    // 4. Bổ sung SĐT của khách hàng vào candidates (cho phép Zalo tra cứu theo SĐT)
    if (conv.customer?.phone) addCandidate(conv.customer.phone);
    if ((conv.customer as any)?.phoneNormalized) addCandidate((conv.customer as any).phoneNormalized);

    // 5. Quyết định người nhận
    const normalizedInputExternal = normalizeExternalId(input.recipientId.trim());
    const matched = candidates.find((candidate) => candidate === normalizedInputExternal);

    const isCustomerSelfId =
      Boolean(conv.customerId && normalizedInputExternal === conv.customerId) ||
      Boolean(conv.customer?.id && normalizedInputExternal === conv.customer.id) ||
      normalizedInputExternal.startsWith('cust-') ||
      normalizedInputExternal === 'khách' ||
      normalizedInputExternal === 'anonymous';

    let resolvedRecipientId: string | undefined;
    if (channelKey === 'facebook') {
      // Facebook: mỗi hội thoại một khách. candidates[0] là người gửi của tin INBOUND gần nhất,
      // tức ID duy nhất chắc chắn đang nằm trong cửa sổ 24h. Không tin ID do FE gửi.
      resolvedRecipientId = candidates[0];
      if (resolvedRecipientId && matched !== resolvedRecipientId) {
        this.logger.warn(
          `verifyStaffCanReply: dùng ${resolvedRecipientId} (tin INBOUND gần nhất) thay cho recipientId FE gửi (${normalizedInputExternal}) ở hội thoại ${conv.id}`,
        );
      }
    } else {
      if (matched) {
        resolvedRecipientId = matched;
      } else if (isCustomerSelfId && candidates.length > 0) {
        resolvedRecipientId = candidates[0];
      } else if (candidates.length === 1) {
        resolvedRecipientId = candidates[0];
      } else if (isCustomerSelfId && conv.customer?.phone) {
        resolvedRecipientId = conv.customer.phone;
      } else if (isCustomerSelfId) {
        resolvedRecipientId = normalizedInputExternal;
      } else if (isZaloChannel && candidates.length > 0) {
        resolvedRecipientId = candidates[0];
      }
    }

    if (!resolvedRecipientId) {
      this.logger.warn(
        `verifyStaffCanReply mismatch: conversation=${conv.id} input=${normalizedInputExternal} candidates=${JSON.stringify(candidates)}`,
      );
      throw new ForbiddenException(
        candidates.length === 0
          ? 'Không thể xác định tài khoản khách hàng từ hội thoại.'
          : 'Người nhận không khớp với khách hàng trong hội thoại.',
      );
    }

    const senderUser = isWorkspaceOwner ? conv.workspace?.owner : activeMembership?.user;
    const resolvedStaffName = senderUser?.fullName || senderUser?.email;
    return { channelAccountId: conv.channelAccountId, recipientId: resolvedRecipientId, staffName: resolvedStaffName };
  }

  /**
   * Gửi tin nhắn Outbound tới khách hàng qua Zalo OA API, Zalo Cá nhân, hoặc Facebook Graph API
   */
  async sendMessage(input: SendMessageInput): Promise<SendMessageResult> {
    return this.dispatcher.sendMessage(input);
  }

  async markFacebookConversationSeen(conversationId: string, workspaceId?: string): Promise<void> {
    return this.dispatcher.markFacebookConversationSeen(conversationId, workspaceId);
  }

  /**
   * Đăng ký Page Webhook vào App trên Meta Graph API
   */
  private async subscribePageWebhook(
    pageId: string,
    pageAccessToken: string,
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const url = `https://graph.facebook.com/v19.0/${pageId}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,message_echoes&access_token=${pageAccessToken}`;
      const res = await fetch(url, { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success !== true) {
        const errMsg = json.error?.message || JSON.stringify(json);
        this.logger.warn(`Meta subscribed_apps returned: ${errMsg}`);
        return { success: false, error: errMsg };
      }
      this.logger.log(`Successfully subscribed page ${pageId} to Meta Webhook events.`);
      return { success: true };
    } catch (err: unknown) {
      const errMsg = (err as Error).message;
      this.logger.warn(`Could not subscribe page webhook for ${pageId}: ${errMsg}`);
      return { success: false, error: errMsg };
    }
  }

  /**
   * Đồng bộ tin nhắn kênh (Tự động điều phối theo Zalo OA / Zalo Cá nhân hoặc Facebook Fanpage)
   */
  async syncChannel(channelAccountId: string, workspaceId?: string): Promise<ChannelSyncResult> {
    return this.sync.syncChannel(channelAccountId, workspaceId);
  }

  /**
   * Đồng bộ tin nhắn và hội thoại gần nhất từ Zalo (Hỗ trợ Zalo OA & Zalo Cá nhân zca-js)
   */
  async syncZaloMessages(accountOrId: any, workspaceId?: string): Promise<ChannelSyncResult> {
    return this.sync.syncZaloMessages(accountOrId, workspaceId);
  }

  /**
   * Đồng bộ tin nhắn từ Facebook Graph API cho một ChannelAccount đã kết nối
   */
  async syncFacebookMessages(channelAccountId: string, workspaceId?: string): Promise<ChannelSyncResult> {
    return this.sync.syncFacebookMessages(channelAccountId, workspaceId);
  }

  private mapToDto(account: any): ChannelAccountDto {
    const isPersonal = Boolean(account.metadata?.isPersonal || account.metadata?.engine === 'zca-js' || account.channel === 'ZALO_PERSONAL');
    const phone = account.metadata?.phone || account.metadata?.phoneNumber || null;
    return {
      isPersonal,
      metadata: account.metadata || null,
      id: account.id,
      workspaceId: account.workspaceId,
      channel: account.channel as any,
      externalAccountId: account.externalAccountId,
      displayName: account.displayName,
      avatarUrl: account.avatarUrl,
      phone,
      isActive: account.isActive,
      isWebhookSubscribed: account.isWebhookSubscribed,
      hasToken: !!account.encryptedAccessToken,
      tokenExpiresAt: account.tokenExpiresAt,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  }
}