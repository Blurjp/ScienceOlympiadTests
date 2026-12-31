/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { TakeOnline } from '@/components/test-archive/take-online';

let status = 'authenticated';
jest.mock('next-auth/react', () => ({ useSession: () => ({ status }) }));

const allowance = { testId: null, isPro: false, used: 2, limit: 5 };
let get: { ok: boolean; body: unknown };
let post: { ok: boolean; body: unknown };
const show = () => render(<TakeOnline file="f1" testName="Test.pdf" keyName="Key.pdf" testUrl="https://drive.google.com/x" />);

beforeEach(() => {
  status = 'authenticated';
  get = { ok: true, body: allowance };
  post = { ok: true, body: { testId: 't9', questions: 40, scored: 38 } };
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    const { ok, body } = init?.method === 'POST' ? post : get;
    return { ok, json: async () => body };
  }) as unknown as typeof fetch;
});

test('prepares the test, then lets the student start it', async () => {
  show();
  expect(await screen.findByText(/3 of 5 free archive tests left/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Prepare the test' }));
  expect(screen.getByText('Preparing your test…')).toBeInTheDocument();
  expect(await screen.findByText('Ready: 40 questions, 50 minutes')).toBeInTheDocument();
  expect(screen.getByText(/38 of them are scored/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Start the test' })).toHaveAttribute('href', '/?test=t9');
});

test('a signed-out visitor is sent to sign in and back', () => {
  status = 'unauthenticated';
  show();
  expect(screen.getByRole('link', { name: 'Sign in to take online' })).toHaveAttribute(
    'href',
    '/login?callbackUrl=%2Ftest-archive%2Ftake%3Ffile%3Df1'
  );
  expect(global.fetch).not.toHaveBeenCalled();
});

test('a test already added starts straight away', async () => {
  get.body = { ...allowance, used: 5, testId: 't1' };
  show();
  expect(await screen.findByRole('link', { name: 'Start the test' })).toHaveAttribute('href', '/?test=t1');
});

test('at the limit it offers Pro instead', async () => {
  get.body = { ...allowance, used: 5 };
  show();
  expect(await screen.findByRole('link', { name: /See Pro/ })).toHaveAttribute('href', '/pricing');
  expect(screen.queryByRole('button', { name: 'Prepare the test' })).toBeNull();
});

test('a final refusal cannot be retried; a passing failure can', async () => {
  post = { ok: false, body: { error: 'Try later' } };
  show();
  await screen.findByText(/3 of 5/);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare the test' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Try later');
  post = { ok: false, body: { error: 'No key', final: true } };
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No key')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('a failed allowance check can be repeated', async () => {
  get = { ok: false, body: { error: 'Down' } };
  show();
  await screen.findByText('Down');
  get = { ok: true, body: allowance };
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/3 of 5/)).toBeInTheDocument();
});
