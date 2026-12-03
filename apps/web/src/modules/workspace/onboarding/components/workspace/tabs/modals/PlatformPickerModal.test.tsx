/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PlatformPickerModal } from './PlatformPickerModal.js';

describe('PlatformPickerModal Zalo connection options', () => {
  afterEach(cleanup);

  it('routes Zalo OA selection to the Official Account connection flow', () => {
    const onSelectPlatform = vi.fn();

    render(
      <PlatformPickerModal
        isOpen
        onClose={vi.fn()}
        onSelectPlatform={onSelectPlatform}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Zalo Official Account/ }));

    expect(onSelectPlatform).toHaveBeenCalledWith('ZALO', 'OA');
  });

  it('offers Zalo Personal as a separate QR connection option', () => {
    const onSelectPlatform = vi.fn();

    render(
      <PlatformPickerModal
        isOpen
        onClose={vi.fn()}
        onSelectPlatform={onSelectPlatform}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Zalo Cá nhân/ }));

    expect(onSelectPlatform).toHaveBeenCalledWith('ZALO', 'PERSONAL');
  });
});
