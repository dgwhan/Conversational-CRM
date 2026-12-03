/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { LoginForm } from './LoginForm.js';
import { I18nProvider } from '../../../i18n/I18nContext.js';

describe('LoginForm remember-me default', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('remembers the session by default', () => {
    render(
      <I18nProvider>
        <LoginForm onSuccess={vi.fn()} onForgotPassword={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
  });

  it('respects a previously saved opt-out', () => {
    localStorage.setItem('polarisx.authRememberMe', 'false');

    render(
      <I18nProvider>
        <LoginForm onSuccess={vi.fn()} onForgotPassword={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
  });
});
