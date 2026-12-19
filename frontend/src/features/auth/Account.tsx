import { Link } from 'react-router-dom';
import { useState, type FormEvent } from 'react';
import { Check, LockKeyhole } from 'lucide-react';
import { z } from 'zod';

import type { Bootstrap } from '@/lib/api/contracts';
import { request } from '@/lib/api/client';
import { BumbleCDMark, BumbleCDWordmark } from '@/ui/brand';
import { AuthProductPanel } from './AuthProductPanel';
import {
  BumbleCDAlert, BumbleCDButton, BumbleCDPasswordInput, BumbleCDText,
} from '@/ui';

const passwordChange = z.object({
  old_password: z.string().min(1, 'Enter your current password.'),
  new_password1: z.string().min(8, 'Use at least 8 characters for your new password.'),
  new_password2: z.string().min(1, 'Confirm your new password.'),
}).refine((values) => values.new_password1 === values.new_password2, {
  path: ['new_password2'],
  message: 'The new passwords do not match.',
});

const replySchema = z.object({ message: z.string() });

export function Account({
  bootstrap,
  scheme,
  onToggleScheme,
}: {
  bootstrap: Bootstrap;
  scheme: 'light' | 'dark';
  onToggleScheme: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const parsed = passwordChange.safeParse(values);
    if (!parsed.success) {
      setMessage(null);
      setError(parsed.error.issues[0]?.message ?? 'Check the password fields and try again.');
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await request('account/password/', replySchema, undefined, {
        body: parsed.data,
        csrf: bootstrap.csrf,
      });
      setMessage(response.message);
      form.reset();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to update your password.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wg-auth" data-enter="auth-shell">
      <a className="wg-skip" href="#auth-main">Skip to content</a>

      <div className="wg-auth-shell">
        <main id="auth-main" className="wg-auth-form-panel" tabIndex={-1}>
          <div className="wg-auth-brandbar">
            <Link className="wg-auth-brand" to="/" aria-label="BumbleCD home">
              <BumbleCDMark size={27} />
              <BumbleCDWordmark compact />
            </Link>
            <span className="wg-auth-version">v{bootstrap.version}</span>
          </div>

          <div className="wg-auth-form-wrap">
            <BumbleCDText className="wg-auth-kicker">Account security</BumbleCDText>
            <h1 className="wg-auth-title">Change your password</h1>
            <BumbleCDText className="wg-auth-lede">
              Update the password for {bootstrap.username}. Your active session stays open.
            </BumbleCDText>

            {error && <BumbleCDAlert color="red" role="alert">{error}</BumbleCDAlert>}
            {message && <BumbleCDAlert color="green" role="status">{message}</BumbleCDAlert>}

            <form className="wg-auth-form" onSubmit={submit} noValidate>
              <BumbleCDPasswordInput
                name="old_password"
                label="Current password"
                autoComplete="current-password"
                required
                autoFocus
              />
              <BumbleCDPasswordInput
                name="new_password1"
                label="New password"
                description="Use at least 8 characters and avoid common or numeric-only passwords."
                autoComplete="new-password"
                required
              />
              <BumbleCDPasswordInput
                name="new_password2"
                label="Confirm new password"
                autoComplete="new-password"
                required
              />
              <BumbleCDButton
                type="submit"
                fullWidth
                loading={busy}
                className="wg-auth-submit"
                rightSection={<Check size={16} aria-hidden="true" />}
              >
                Update password
              </BumbleCDButton>
            </form>

            <div className="wg-auth-account-links">
              <Link className="wg-auth-back" to="/">Back to dashboard</Link>
            </div>

            <BumbleCDText className="wg-auth-form-status" role="status" aria-live="polite">
              <LockKeyhole size={14} aria-hidden="true" /> Password changes apply immediately.
            </BumbleCDText>
          </div>

          <BumbleCDText className="wg-auth-foot">Self-hosted control plane · Apache-2.0</BumbleCDText>
        </main>

        {/* Keep the account screen visually continuous with the sign-in flow. */}
        <AuthProductPanel scheme={scheme} onToggleScheme={onToggleScheme} />
      </div>
    </div>
  );
}
