import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestAccess } from './request-access';

const { insert, values, save } = vi.hoisted(() => {
  const save = vi.fn();
  const values = vi.fn(() => ({ onConflictDoNothing: save }));
  const insert = vi.fn(() => ({ values }));
  return { insert, values, save };
});

vi.mock('@glapi/database', () => ({
  db: { insert },
  earlyAccessSignups: {},
}));

function signup(email: string) {
  const form = new FormData();
  form.set('email', email);
  return requestAccess('idle', form);
}

describe('public beta invitations', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['', 'bad', 'a@b', 'a'.repeat(250) + '@example.com'])(
    'rejects malformed and overlong addresses before writing',
    async (email) => {
      expect(await signup(email)).toBe('invalid');
      expect(insert).not.toHaveBeenCalled();
    },
  );

  it('normalizes the address and gives repeat requests the same confirmation', async () => {
    for (const email of ['  Name+Test@Example.org ', 'name+test@example.org']) {
      expect(await signup(email)).toBe('joined');
      expect(values).toHaveBeenLastCalledWith({ email: 'name+test@example.org' });
    }
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('does not confirm a failed write or log the submitted address', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      save.mockRejectedValueOnce(new Error('could not insert user@example.org'));
      expect(await signup('user@example.org')).toBe('unavailable');
      expect(JSON.stringify(log.mock.calls)).not.toContain('user@example.org');
    } finally {
      log.mockRestore();
    }
  });
});
