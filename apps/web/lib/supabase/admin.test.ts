jest.mock('server-only', () => ({}), { virtual: true });

import { createAdminClient, hasServiceRoleKey } from './admin';

describe('server admin client configuration', () => {
  const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;

    if (originalUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
  });

  it('fails clearly when the server-only service-role setting is missing', () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid';

    expect(hasServiceRoleKey()).toBe(false);
    expect(() => createAdminClient()).toThrow(
      /SUPABASE_SERVICE_ROLE_KEY is not set.*server-side only/s,
    );
  });
});
