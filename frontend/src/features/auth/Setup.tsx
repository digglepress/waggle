import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';

import type { Bootstrap } from '@/lib/api/contracts';
import { BumbleCDAlert, BumbleCDButton, BumbleCDPasswordInput, BumbleCDText, BumbleCDTextInput } from '@/ui';
import { BumbleCDMark, BumbleCDWordmark } from '@/ui/brand';
import { AuthProductPanel } from './AuthProductPanel';

const credentials = z.object({
  username: z.string().trim().min(1, 'Enter a username.').max(150),
  password: z.string().min(8, 'Use at least 8 characters.'),
  password_confirm: z.string(),
}).refine((values) => values.password === values.password_confirm, 'Passwords do not match.');

export function Setup({ bootstrap, scheme, onToggleScheme }: {
  bootstrap: Bootstrap;
  scheme: 'light' | 'dark';
  onToggleScheme: () => void;
}) {
  const [query] = useSearchParams();
  const setup = bootstrap.setup;
  const [error, setError] = useState(Object.values(setup?.errors ?? {}).flat().join(' '));
  const token = query.get('token');

  function validate(event: FormEvent<HTMLFormElement>) {
    const parsed = credentials.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
    if (!parsed.success) {
      event.preventDefault();
      setError(parsed.error.issues[0]?.message ?? 'Check your account details.');
    }
  }

  return (
    <div className="wg-auth" data-enter="auth-shell">
      <div className="wg-auth-shell">
        <main className="wg-auth-form-panel">
          <div className="wg-auth-brandbar">
            <BumbleCDMark size={27} /><BumbleCDWordmark compact />
          </div>
          <div className="wg-auth-form-wrap">
            <h1 className="wg-auth-title">Create administrator</h1>
            <BumbleCDText className="wg-auth-lede">This account will be the owner of this BumbleCD installation.</BumbleCDText>
            {error && <BumbleCDAlert role="alert" color="red">{error}</BumbleCDAlert>}
            <form method="post" className="wg-auth-form" onSubmit={validate}>
              <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
              {setup?.tokenRequired && (token
                ? <input type="hidden" name="token" value={token} />
                : <BumbleCDPasswordInput name="token" label="Setup token" autoComplete="off" required />)}
              <BumbleCDTextInput name="username" label="Username" autoComplete="username" required defaultValue={setup?.username} />
              <BumbleCDTextInput name="email" type="email" label="Email (optional)" autoComplete="email" defaultValue={setup?.email} />
              <BumbleCDPasswordInput name="password" label="Password" autoComplete="new-password" required />
              <BumbleCDPasswordInput name="password_confirm" label="Confirm password" autoComplete="new-password" required />
              <BumbleCDButton type="submit" fullWidth>Create administrator</BumbleCDButton>
            </form>
          </div>
        </main>
        <AuthProductPanel scheme={scheme} onToggleScheme={onToggleScheme} />
      </div>
    </div>
  );
}
