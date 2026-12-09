/**
 * SSRF guard: the connection must use the DNS answers that were checked.
 */
import { pinnedLookup } from '@/lib/url-guard';

describe('pinnedLookup', () => {
  const addresses = [{ address: '93.184.216.34', family: 4 }];

  test('returns exactly the validated addresses when all are requested', () => {
    const callback = jest.fn();

    pinnedLookup(addresses)('anything.test', { all: true }, callback);

    expect(callback).toHaveBeenCalledWith(null, addresses);
  });

  test('returns the first validated address, whatever hostname is asked for', () => {
    const callback = jest.fn();

    pinnedLookup(addresses)('localhost', {}, callback);

    expect(callback).toHaveBeenCalledWith(null, '93.184.216.34', 4);
  });
});
