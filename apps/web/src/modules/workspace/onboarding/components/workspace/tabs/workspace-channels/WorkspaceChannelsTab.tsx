import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import {
  PageToolbar,
  SearchInput,
  Select,
  Button,
} from '../../../../../../../components/ui/index.js';
import { ConnectedChannelsList } from './ConnectedChannelsList.js';
import { AvailablePlatformsSection } from './AvailablePlatformsSection.js';
import { PlatformPickerModal, ChannelDetailModal } from '../modals/index.js';
import type {
  ConnectedChannelItem,
  WorkspaceChannelsTabProps,
} from './types.js';

export const WorkspaceChannelsTab: React.FC<WorkspaceChannelsTabProps> = ({
  channels,
  isOwner,
  canManageChannels = isOwner,
  canConnectChannels = canManageChannels,
  isLoading,
  syncingChannelId,
  togglingChannelId,
  onSyncChannel,
  onToggleChannel,
  onDisconnectChannel,
  onOpenConnectModal,
}) => {
  const [isPlatformPickerOpen, setIsPlatformPickerOpen] = useState(false);
  const [selectedChannelDetail, setSelectedChannelDetail] = useState<ConnectedChannelItem | null>(null);
  const [channelSearch, setChannelSearch] = useState('');
  const [platformFilter, setPlatformFilter] = useState<string>('ALL');

  const filteredChannels = channels.filter((ch) => {
    if (platformFilter === 'ZALO_PERSONAL') {
      if (ch.channel !== 'ZALO' || !ch.metadata?.isPersonal) return false;
    } else if (platformFilter === 'ZALO') {
      if (ch.channel !== 'ZALO' || ch.metadata?.isPersonal) return false;
    } else if (platformFilter !== 'ALL' && ch.channel !== platformFilter) {
      return false;
    }
    const q = channelSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      ch.displayName.toLowerCase().includes(q) ||
      ch.externalAccountId.toLowerCase().includes(q) ||
      ch.channel.toLowerCase().includes(q)
    );
  });

  const platformFilterOptions = [
    { value: 'ALL', label: 'Tất cả nền tảng' },
    { value: 'FACEBOOK', label: 'Facebook Messenger' },
    { value: 'ZALO', label: 'Zalo OA' },
    { value: 'ZALO_PERSONAL', label: 'Zalo Cá nhân' },
    { value: 'TIKTOK', label: 'TikTok' },
  ];

  const hasActiveFilters = Boolean(channelSearch.trim()) || platformFilter !== 'ALL';

  return (
    <div className="space-y-3.5 pt-1">
      {/* 1. Toolbar tìm kiếm & lọc kênh */}
      <PageToolbar
        search={
          <SearchInput
            value={channelSearch}
            onChange={setChannelSearch}
            placeholder="Tìm kiếm kênh kết nối theo tên hoặc ID... (Nhấn /)"
            shortcutHint="/"
            size="sm"
          />
        }
        filters={
          <Select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value)}
            options={platformFilterOptions}
            size="sm"
          />
        }
        actions={
          canConnectChannels ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={13} />}
              onClick={() => setIsPlatformPickerOpen(true)}
            >
              Thêm kênh
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              icon={<Plus size={13} />}
              onClick={() => onOpenConnectModal('ZALO', undefined, 'PERSONAL')}
              title="Kết nối hoặc duy trì phiên Zalo cá nhân"
            >
              Kết nối Zalo
            </Button>
          )
        }
      />

      {/* 2. Danh sách kênh kết nối */}
      <ConnectedChannelsList
        channels={filteredChannels}
        isLoading={isLoading}
        hasActiveFilters={hasActiveFilters}
        canManageChannels={canManageChannels}
        canConnectChannels={canConnectChannels}
        canDisconnect={isOwner}
        syncingChannelId={syncingChannelId}
        togglingChannelId={togglingChannelId}
        onOpenConnectModal={onOpenConnectModal}
        onOpenPlatformPicker={() => setIsPlatformPickerOpen(true)}
        onOpenChannelDetails={setSelectedChannelDetail}
        onSyncChannel={onSyncChannel}
        onToggleChannel={onToggleChannel}
        onDisconnectChannel={onDisconnectChannel}
      />

      {/* 3. Nền tảng khả dụng (Sử dụng PageSection chuẩn hệ thống) */}
      <AvailablePlatformsSection
        canConnectChannels={canConnectChannels}
        onOpenConnectModal={(channelKey, zaloMode) =>
          onOpenConnectModal(channelKey, undefined, zaloMode)
        }
      />

      {/* 4. Modal Chọn nền tảng */}
      <PlatformPickerModal
        isOpen={isPlatformPickerOpen}
        onClose={() => setIsPlatformPickerOpen(false)}
        onSelectPlatform={(channelKey, zaloMode) =>
          onOpenConnectModal(channelKey, undefined, zaloMode)
        }
      />

      {/* 5. Modal Chi tiết kết nối */}
      <ChannelDetailModal
        channel={selectedChannelDetail}
        onClose={() => setSelectedChannelDetail(null)}
        onOpenConnectModal={(channelKey, zaloMode) =>
          onOpenConnectModal(channelKey, undefined, zaloMode)
        }
        onSyncChannel={onSyncChannel}
        onDisconnectChannel={onDisconnectChannel}
        canDisconnect={isOwner}
        isSyncing={selectedChannelDetail ? syncingChannelId === selectedChannelDetail.id : false}
      />
    </div>
  );
};
