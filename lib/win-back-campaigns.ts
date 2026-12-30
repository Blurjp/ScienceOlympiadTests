/**
 * The win-back emails there are, by name.
 *
 * Shared by lib/win-back.ts (which renders them), the admin route, and the
 * admin dashboard's campaign menu, so it must stay free of server-only code.
 */

export type WinBackCampaign = 'new-tests' | 'test-archive' | 'quick-practice';

export interface WinBackCampaignInfo {
  id: WinBackCampaign;
  /** Shown in the admin dashboard's campaign menu. */
  label: string;
  /** One line under the menu, so the admin knows what the email says. */
  description: string;
}

export const WIN_BACK_CAMPAIGNS: readonly WinBackCampaignInfo[] = [
  {
    id: 'new-tests',
    label: 'New practice tests',
    description: "Lists the public tests added since each user's last visit.",
  },
  {
    id: 'test-archive',
    label: 'Test Archive',
    description:
      'Announces the Test Archive: past exam papers by event, to take online or open as PDFs.',
  },
  {
    id: 'quick-practice',
    label: 'Quick practice',
    description:
      'Announces quick practice: a short test of random questions from the library, in one click.',
  },
];

export const DEFAULT_WIN_BACK_CAMPAIGN: WinBackCampaign = 'new-tests';

export function isWinBackCampaign(value: unknown): value is WinBackCampaign {
  return WIN_BACK_CAMPAIGNS.some((campaign) => campaign.id === value);
}

/**
 * The campaign a request asks for. No value means the default. A value that
 * names no campaign is an error: a send must never fall back to a different
 * email than the one the admin chose.
 */
export function parseWinBackCampaign(
  value: unknown
): { ok: true; campaign: WinBackCampaign } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') {
    return { ok: true, campaign: DEFAULT_WIN_BACK_CAMPAIGN };
  }
  if (isWinBackCampaign(value)) return { ok: true, campaign: value };
  return {
    ok: false,
    error: `Unknown campaign "${String(value).slice(0, 40)}". Choose one of: ${WIN_BACK_CAMPAIGNS.map(
      (campaign) => campaign.id
    ).join(', ')}.`,
  };
}
