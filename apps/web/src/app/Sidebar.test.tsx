/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from './Sidebar.js';

const mocks = vi.hoisted(() => ({
  workspaceContext: {
    config: { terminology: { pipelineName: 'Pipeline' } },
    activeWorkspaceId: '',
    myWorkspaces: [] as Array<{ id: string; role: 'OWNER' | 'STAFF'; isOwner: boolean }>,
    isWorkspaceListLoading: false,
  },
}));

vi.mock('../modules/realtime/RealtimeContext.js', () => ({
  useRealtime: () => ({ unreadCount: 0 }),
}));

vi.mock('../modules/workspace/WorkspaceConfigContext.js', () => ({
  useWorkspaceConfig: () => mocks.workspaceContext,
}));

vi.mock('../i18n/index.js', () => ({
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}));

function renderSidebar() {
  return render(
    <MemoryRouter>
      <Sidebar />
    </MemoryRouter>,
  );
}

describe('Sidebar workspace access', () => {
  afterEach(() => {
    cleanup();
    mocks.workspaceContext.myWorkspaces = [];
    mocks.workspaceContext.isWorkspaceListLoading = false;
  });

  it('shows only workspace navigation when the user has no workspace', () => {
    renderSidebar();

    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: /nav\.onboarding/ })).toBeInTheDocument();
  });

  it('shows only workspace navigation while workspace membership is loading', () => {
    mocks.workspaceContext.isWorkspaceListLoading = true;
    renderSidebar();

    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('shows the full navigation when the user has a workspace', () => {
    mocks.workspaceContext.myWorkspaces = [
      { id: 'workspace-1', role: 'OWNER', isOwner: true },
    ];
    renderSidebar();

    expect(screen.getAllByRole('link')).toHaveLength(7);
    expect(screen.getByRole('link', { name: /nav\.reportsStats/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /nav\.onboarding/ })).toBeInTheDocument();
  });
});
