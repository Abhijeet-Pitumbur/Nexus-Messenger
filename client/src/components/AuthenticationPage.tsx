// client/src/components/AuthenticationPage.tsx

/**
 * Nexus Messenger — Authentication screen.
 *
 * @overview
 * Renders a centered sign-in / create-account form with:
 * - Branding and mode-specific headline.
 * - Username/password inputs with validation and password visibility toggle.
 * - Primary submit and secondary mode toggle actions.
 *
 * On successful submission:
 * - Stores the JWT under the "token" key in localStorage.
 * - Invokes `onAuthenticate` to allow the shell to transition into the app.
 *
 * @ui-contract
 * - Errors are communicated via the global banner system.
 * - Submit buttons render loading states to prevent duplicate submissions.
 */

import { useState } from 'react';
import { API_BASE_URL } from '../config';
import { useBanner } from '../hooks/BannerProvider';
import logo from '../assets/logo.png';
import showPasswordIcon from '../assets/icons/show-password.png';
import hidePasswordIcon from '../assets/icons/hide-password.png';

/** Props for the authentication page component. */
export interface AuthenticationPageProps {
    /**
     * Callback invoked after a valid JWT is persisted to localStorage.
     * Used by the application shell to re-evaluate authentication state.
     */
    onAuthenticate: () => void;
}

/** Endpoint paths used by this form. */
const ENDPOINT = {
    signIn: '/sign-in',
    createAccount: '/create-account',
} as const;

export function AuthenticationPage({ onAuthenticate }: AuthenticationPageProps) {
    /* ───────────────────────────── Local form state ───────────────────────── */

    /** Username field (controlled). */
    const [username, setUsername] = useState('');
    /** Password field (controlled). */
    const [password, setPassword] = useState('');

    /** Indicates whether the view is in "create account" mode. */
    const [isNewUser, setIsNewUser] = useState(false);

    /** Submission spinner flag used to disable actions while pending. */
    const [isLoading, setIsLoading] = useState(false);

    const { showBanner } = useBanner();

    /** Toggles password field visibility. */
    const [showPassword, setShowPassword] = useState(false);

    /**
     * Submit handler for both modes (sign-in and create-account).
     *
     * @flow
     * 1) Validate presence of username and password.
     * 2) POST credentials to the selected endpoint.
     * 3) On 200 OK, save the JWT and call `onAuthenticate`.
     * 4) On failure, surface the server-provided error via banner.
     */
    async function handleSubmitAuthentication(event: React.FormEvent) {
        event.preventDefault();

        const missingUsername = username.trim().length === 0;
        const missingPassword = password.length === 0;

        // Basic client-side validation with contextual messages.
        if (missingUsername && missingPassword) {
            showBanner({ type: 'error', message: 'Enter your username and password' });
            return;
        }
        if (missingUsername) {
            showBanner({ type: 'error', message: 'Enter your username' });
            return;
        }
        if (missingPassword) {
            showBanner({ type: 'error', message: 'Enter your password' });
            return;
        }

        setIsLoading(true);

        try {
            const route = isNewUser ? ENDPOINT.createAccount : ENDPOINT.signIn;

            const response = await fetch(`${API_BASE_URL}${route}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    username: username.trim(),
                    password,
                }),
            });

            const data = await response.json();

            if (!response.ok) {
                // Use server error when present; provide a mode-aware fallback.
                showBanner({
                    type: 'error',
                    message:
                        data.error ||
                        (isNewUser ? 'Failed to create account' : 'Failed to sign in'),
                });
                return;
            }

            // Persist JWT and notify the shell to switch screens.
            localStorage.setItem('token', data.token);
            onAuthenticate();
        } catch {
            showBanner({ type: 'error', message: 'Network error' });
        } finally {
            setIsLoading(false);
        }
    }

    /**
     * Password autocomplete mode:
     * - "new-password" when creating an account.
     * - "current-password" when signing in.
     */
    const passwordAutocomplete = isNewUser ? 'new-password' : 'current-password';

    return (
        <div className="authentication-page-container">
            <div className="authentication-pane">
                {/* Header: branding and animated headline switch */}
                <header className="authentication-header">
                    <div className="authentication-subheadline">WELCOME</div>
                    <img
                        src={logo}
                        alt="Nexus Messenger"
                        className="authentication-logo"
                        draggable={false}
                    />
                    <div className="authentication-headline-switch">
                        <h2
                            className={`authentication-headline ${isNewUser ? 'show-headline' : ''}`}
                        >
                            Create a new account
                        </h2>
                        <h2
                            className={`authentication-headline ${!isNewUser ? 'show-headline' : ''}`}
                        >
                            Sign in to your account
                        </h2>
                    </div>
                </header>

                {/* Credentials form */}
                <form className="form-textfields" onSubmit={handleSubmitAuthentication} noValidate>
                    {/* Username */}
                    <label className="form-textfield">
                        <span className="form-textfield-label">Username</span>
                        <input
                            className="form-textfield-input"
                            value={username}
                            onChange={(event) => setUsername(event.target.value)}
                            placeholder="Username"
                            required
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            autoComplete="username"
                            autoFocus
                        />
                    </label>

                    {/* Password + visibility toggle */}
                    <label className="form-textfield">
                        <span className="form-textfield-label">Password</span>
                        <div className="form-password-textfield">
                            <input
                                className="form-textfield-input textfield-with-trailing-icon"
                                type={showPassword ? 'text' : 'password'}
                                value={password}
                                onChange={(event) => setPassword(event.target.value)}
                                placeholder="Password"
                                required
                                autoComplete={passwordAutocomplete}
                            />
                            <button
                                type="button"
                                className="password-visibility-toggle"
                                onMouseDown={(event) => event.preventDefault()} // prevent input blur
                                onClick={() => setShowPassword((value) => !value)}
                                tabIndex={-1}
                            >
                                <img
                                    src={showPassword ? hidePasswordIcon : showPasswordIcon}
                                    draggable={false}
                                />
                            </button>
                        </div>
                    </label>

                    {/* Primary submit */}
                    <button
                        className="form-button form-primary-button"
                        type="submit"
                        disabled={isLoading}
                    >
                        {isLoading
                            ? isNewUser
                                ? 'Creating account…'
                                : 'Signing in…'
                            : isNewUser
                              ? 'Create account'
                              : 'Sign in'}
                    </button>

                    {/* Secondary action: switch modes */}
                    <button
                        type="button"
                        className="form-button form-secondary-button"
                        onClick={() => {
                            setIsNewUser(!isNewUser);
                        }}
                        disabled={isLoading}
                    >
                        {isNewUser ? 'Sign in instead' : 'Create an account instead'}
                    </button>
                </form>
            </div>
        </div>
    );
}
