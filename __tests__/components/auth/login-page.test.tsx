/**
 * @jest-environment jsdom
 *
 * The sign-in page. "Sign in with Google" always lets the visitor choose
 * which Google account to use: on a shared device, Google would otherwise
 * silently reuse the account that is already signed in to the browser.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LoginPage from '@/app/login/page';

jest.mock('next-auth/react', () => ({ signIn: jest.fn() }));
jest.mock('lucide-react', () => ({
  Chrome: () => <span data-testid="chrome-icon" />,
  Loader2: () => <span data-testid="loader-icon" />,
}));

import { signIn } from 'next-auth/react';

const mockSignIn = signIn as jest.Mock;

function pressSignIn() {
  render(<LoginPage />);
  fireEvent.click(screen.getByRole('button', { name: /Sign in with Google/i }));
  return waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
}

describe('login page', () => {
  beforeEach(() => {
    mockSignIn.mockReset();
    mockSignIn.mockResolvedValue(undefined);
    window.history.replaceState({}, '', '/login');
  });

  test('asks Google for its account picker instead of reusing the signed-in account', async () => {
    await pressSignIn();

    expect(mockSignIn).toHaveBeenCalledWith('google', { callbackUrl: '/' }, { prompt: 'select_account' });
  });

  test('returns to the same-origin page the visitor was sent from', async () => {
    window.history.replaceState({}, '', '/login?callbackUrl=/import');

    await pressSignIn();

    expect(mockSignIn).toHaveBeenCalledWith('google', { callbackUrl: '/import' }, { prompt: 'select_account' });
  });

  test('does not hand the visitor to another site after signing in', async () => {
    window.history.replaceState({}, '', '/login?callbackUrl=//evil.example/steal');

    await pressSignIn();

    expect(mockSignIn).toHaveBeenCalledWith('google', { callbackUrl: '/' }, { prompt: 'select_account' });
  });
});
