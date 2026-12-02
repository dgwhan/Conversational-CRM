import { describe, expect, it, vi } from 'vitest';
import { ChannelManagerService } from '../../src/modules/channel-connection/application/channels/channel-manager.service.js';

const STAFF_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OUTSIDER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CONVERSATION_ID = '11111111-2222-4333-8444-555555555555';

describe('ChannelManagerService.verifyStaffCanReply conversation ID', () => {
  const makeService = (options?: {
    ownerId?: string;
    members?: Array<{ id: string; userId: string; user: { id: string; fullName: string; email: string } }>;
  }) => {
    const ownerId = options?.ownerId ?? OWNER_ID;
    const members = options?.members ?? [
      {
        id: 'member-1',
        userId: STAFF_ID,
        user: { id: STAFF_ID, fullName: 'Nguyễn An', email: 'an@example.test' },
      },
    ];
    const findFirst = vi.fn().mockResolvedValue({
      id: CONVERSATION_ID,
      channelAccountId: 'channel-account-1',
      workspace: {
        id: 'workspace-1',
        ownerId,
        owner: { id: ownerId, fullName: 'Chủ Workspace', email: 'owner@example.test' },
        members,
      },
      customer: { channelIdentities: { facebook: 'customer-1' } },
      channelAccount: { channel: 'FACEBOOK', externalAccountId: 'page-1' },
      messages: [{ senderExternalId: 'customer-1', rawPayload: {} }],
    });
    const service = new ChannelManagerService(
      { conversation: { findFirst } } as any,
      {} as any,
    );
    return { service, findFirst };
  };

  it('rejects a synthetic conversation ID before querying the database', async () => {
    const { service, findFirst } = makeService();

    await expect(service.verifyStaffCanReply({
      conversationId: 'FACEBOOK_page-1_customer-1',
      recipientId: 'customer-1',
      workspaceId: 'workspace-1',
    }, STAFF_ID)).rejects.toThrow('Phải có hội thoại hợp lệ trước khi trả lời.');

    expect(findFirst).not.toHaveBeenCalled();
  });

  it('accepts any active workspace member replying to a UUID conversation even if not assigned', async () => {
    const { service, findFirst } = makeService();

    await expect(service.verifyStaffCanReply({
      conversationId: CONVERSATION_ID,
      recipientId: 'customer-1',
      workspaceId: 'workspace-1',
    }, STAFF_ID)).resolves.toEqual({
      channelAccountId: 'channel-account-1',
      recipientId: 'customer-1',
      staffName: 'Nguyễn An',
    });

    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: CONVERSATION_ID, workspaceId: 'workspace-1' },
    }));
  });

  it('accepts the workspace owner replying to any conversation in their workspace', async () => {
    const { service } = makeService({ members: [] });

    await expect(service.verifyStaffCanReply({
      conversationId: CONVERSATION_ID,
      recipientId: 'customer-1',
      workspaceId: 'workspace-1',
    }, OWNER_ID)).resolves.toEqual({
      channelAccountId: 'channel-account-1',
      recipientId: 'customer-1',
      staffName: 'Chủ Workspace',
    });
  });

  it('accepts Zalo Personal when recipientId is customer UUID and resolves to customer Zalo UID', async () => {
    const CUSTOMER_ID = '22222222-3333-4444-8555-666666666666';
    const findFirst = vi.fn().mockResolvedValue({
      id: CONVERSATION_ID,
      channelAccountId: 'channel-account-zca-1',
      customerId: CUSTOMER_ID,
      workspace: {
        id: 'workspace-1',
        ownerId: OWNER_ID,
        owner: { id: OWNER_ID, fullName: 'Chủ Workspace', email: 'owner@example.test' },
        members: [
          {
            id: 'member-1',
            userId: STAFF_ID,
            user: { id: STAFF_ID, fullName: 'Dương Ngọc Hân', email: 'han@example.test' },
          },
        ],
      },
      customer: {
        id: CUSTOMER_ID,
        phone: '0901234567',
        channelIdentities: { zalo: '987654321', zalo_personal: '987654321' },
      },
      channelAccount: { channel: 'ZALO', externalAccountId: 'zca_my_uid', metadata: { isPersonal: true } },
      messages: [{ senderExternalId: '987654321', rawPayload: { uidFrom: '987654321' } }],
    });
    const service = new ChannelManagerService({ conversation: { findFirst } } as any, {} as any);

    await expect(service.verifyStaffCanReply({
      conversationId: CONVERSATION_ID,
      recipientId: CUSTOMER_ID, // Frontend fallback UUID
      workspaceId: 'workspace-1',
    }, STAFF_ID)).resolves.toEqual({
      channelAccountId: 'channel-account-zca-1',
      recipientId: '987654321',
      staffName: 'Dương Ngọc Hân',
    });
  });

  it('accepts Zalo Personal when recipientId matches customer phone number', async () => {
    const CUSTOMER_ID = '22222222-3333-4444-8555-666666666666';
    const findFirst = vi.fn().mockResolvedValue({
      id: CONVERSATION_ID,
      channelAccountId: 'channel-account-zca-1',
      customerId: CUSTOMER_ID,
      workspace: {
        id: 'workspace-1',
        ownerId: OWNER_ID,
        owner: { id: OWNER_ID, fullName: 'Chủ Workspace', email: 'owner@example.test' },
        members: [
          {
            id: 'member-1',
            userId: STAFF_ID,
            user: { id: STAFF_ID, fullName: 'Dương Ngọc Hân', email: 'han@example.test' },
          },
        ],
      },
      customer: {
        id: CUSTOMER_ID,
        phone: '0901234567',
        channelIdentities: { zalo: '987654321' },
      },
      channelAccount: { channel: 'ZALO', externalAccountId: 'zca_my_uid', metadata: { isPersonal: true } },
      messages: [],
    });
    const service = new ChannelManagerService({ conversation: { findFirst } } as any, {} as any);

    await expect(service.verifyStaffCanReply({
      conversationId: CONVERSATION_ID,
      recipientId: '0901234567',
      workspaceId: 'workspace-1',
    }, STAFF_ID)).resolves.toEqual({
      channelAccountId: 'channel-account-zca-1',
      recipientId: '0901234567',
      staffName: 'Dương Ngọc Hân',
    });
  });

  it('rejects a user who is neither the workspace owner nor an active workspace member', async () => {
    const { service } = makeService({ members: [] });

    await expect(service.verifyStaffCanReply({
      conversationId: CONVERSATION_ID,
      recipientId: 'customer-1',
      workspaceId: 'workspace-1',
    }, OUTSIDER_ID)).rejects.toThrow('Bạn không thuộc workspace của hội thoại này.');
  });
});
