import { describe, expect, it } from 'vitest';

import { bootstrapSchema, operationSchema } from './contracts';

describe('dashboard contracts', () => {
  it('rejects a shell without a CSRF token', () => {
    expect(bootstrapSchema.safeParse({
      screen: 'dashboard', id: null, csrf: '', username: 'operator',
      staff: true, superuser: false, version: 'dev', login: '/login/', logout: '/logout/',
    }).success).toBe(false);
  });

  it('accepts supported queue actions and rejects deletion', () => {
    expect(operationSchema.parse('no_cache')).toBe('no_cache');
    expect(operationSchema.safeParse('delete').success).toBe(false);
  });
});
