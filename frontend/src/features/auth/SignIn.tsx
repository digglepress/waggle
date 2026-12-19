import { Link } from 'react-router-dom';
import { useState, type FormEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import { z } from 'zod';

import type { Bootstrap } from '@/lib/api/contracts';
import { BumbleCDMark, BumbleCDWordmark } from '@/ui/brand';
import { AuthProductPanel } from './AuthProductPanel';
import {
  BumbleCDAlert, BumbleCDButton, BumbleCDPasswordInput, BumbleCDText,
  BumbleCDTextInput,
} from '@/ui';

const credentials = z.object({
  username: z.string().trim().min(1, 'Enter your username.'),
  password: z.string().min(1, 'Enter your password.'),
});

type FieldErrors = Partial<Record<keyof z.infer<typeof credentials>, string>>;

export function SignIn({
  bootstrap,
  scheme,
  onToggleScheme,
}: {
  bootstrap: Bootstrap;
  scheme: 'light' | 'dark';
  onToggleScheme: () => void;
}) {
  const [errors, setErrors] = useState<FieldErrors>({});
  const [showLoginError, setShowLoginError] = useState(bootstrap.loginError);

  function validateBeforeSubmit(event: FormEvent<HTMLFormElement>) {
    const form = event.currentTarget;
    const fields = new FormData(form);
    const result = credentials.safeParse({
      username: fields.get('username'),
      password: fields.get('password'),
    });
    if (result.success) return;
    event.preventDefault();
    const { username, password } = z.flattenError(result.error).fieldErrors;
    setErrors({ username: username?.[0], password: password?.[0] });
    form.querySelector<HTMLInputElement>(username ? '[name="username"]' : '[name="password"]')?.focus();
  }

  function clearError(name: keyof FieldErrors) {
    setShowLoginError(false);
    if (errors[name]) setErrors({ ...errors, [name]: undefined });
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
            <h1 className="wg-auth-title">Welcome back</h1>
            <BumbleCDText className="wg-auth-lede">
              Sign in to deploy services, inspect workloads, and manage your Swarm cluster.
            </BumbleCDText>

            {showLoginError && (
              <BumbleCDAlert color="red" role="alert">Username and password did not match.</BumbleCDAlert>
            )}

            <form className="wg-auth-form" method="post" action={bootstrap.login} noValidate onSubmit={validateBeforeSubmit}>
              <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
              <input type="hidden" name="next" value={bootstrap.next} />

              <BumbleCDTextInput
                label="Username"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                autoFocus
                error={errors.username}
                onChange={() => clearError('username')}
              />
              <BumbleCDPasswordInput
                label="Password"
                name="password"
                autoComplete="current-password"
                required
                error={errors.password}
                onChange={() => clearError('password')}
              />
              <BumbleCDButton
                type="submit"
                fullWidth
                className="wg-auth-submit"
                rightSection={<ArrowRight size={16} aria-hidden="true" />}
              >
                Sign in
              </BumbleCDButton>
            </form>
          </div>

          <BumbleCDText className="wg-auth-foot">Self-hosted control plane · Apache-2.0</BumbleCDText>
        </main>

        <AuthProductPanel scheme={scheme} onToggleScheme={onToggleScheme} />
      </div>
    </div>
  );
}
