// client/src/main.tsx

/**
 * Nexus Messenger — SPA entry point.
 *
 * @overview
 * Mounts the React application and switches between the authentication flow and
 * the main chat UI based on the presence of a valid JWT stored in
 * `localStorage`. The JWT payload provides the display `username` used by the UI.
 *
 * @behavior
 * - When no token is present, renders <AuthenticationPage>.
 * - When a token exists, decodes the payload and renders <App>.
 * - Mirrors the token in component state to drive re-renders on sign-in/sign-out.
 * - Uses a full-screen overlay element to provide a short cross-fade effect
 *   when transitioning between authentication states.
 */

import { useRef, useState, useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { AuthenticationPage } from './components/AuthenticationPage';
import { LoadingOverlayProvider } from './hooks/LoadingOverlayProvider';
import { BannerProvider } from './hooks/BannerProvider';
import './main.css';

/**
 * Root component that selects the current screen (auth or app).
 *
 * @returns JSX element representing the current top-level screen.
 *
 * @details
 * Maintains:
 * - `token`: mirror of the JWT in `localStorage` used to toggle screens.
 * - `screenOverlayRef`: overlay element for cross-fade transitions.
 * - `screenTransitionLocked`: guard to avoid overlapping transitions.
 */
export default function Root() {
    // Mirror the token in state to trigger re-render on sign-in/sign-out.
    const [token, setToken] = useState<string | null>(localStorage.getItem('token'));

    /** Full-screen overlay element used for brief fades between screens. */
    const screenOverlayRef = useRef<HTMLDivElement | null>(null);

    /** Prevents overlapping transitions when multiple auth actions occur quickly. */
    const screenTransitionLocked = useRef(false);

    /**
     * Perform a short cross-fade around a state change.
     *
     * @param swapState Function that mutates the auth state (e.g., set/clear token).
     *
     * @notes
     * - Adds an overlay fade-in, applies the state change while hidden,
     *   then fades the overlay out.
     * - Locks the transition to prevent re-entry while an animation is in progress.
     */
    function fadeScreen(swapState: () => void) {
        if (screenTransitionLocked.current) return;

        const screenOverlay = screenOverlayRef.current;
        if (!screenOverlay) {
            swapState();
            return;
        }

        screenTransitionLocked.current = true;

        // Fade in the overlay to cover the screen.
        screenOverlay.classList.add('active-overlay');

        const onFadeInEnd = (event: TransitionEvent) => {
            if (event.propertyName !== 'opacity') return;
            screenOverlay.removeEventListener('transitionend', onFadeInEnd);

            // Apply the state mutation while the overlay is fully opaque.
            swapState();

            // Next frame, start fading the overlay out.
            requestAnimationFrame(() => {
                const onFadeOutEnd = (event: TransitionEvent) => {
                    if (event.propertyName !== 'opacity') return;
                    screenOverlay.removeEventListener('transitionend', onFadeOutEnd);
                    screenTransitionLocked.current = false;
                };
                screenOverlay.addEventListener('transitionend', onFadeOutEnd);
                screenOverlay.classList.remove('active-overlay');
            });
        };

        screenOverlay.addEventListener('transitionend', onFadeInEnd);
    }

    /**
     * Handle successful authentication.
     *
     * @effects
     * Reads the token from `localStorage` and updates component state with a fade.
     */
    function handleAuthenticate() {
        fadeScreen(() => setToken(localStorage.getItem('token')));
    }

    /**
     * Handle sign-out.
     *
     * @effects
     * Removes the token from `localStorage` and updates component state with a fade.
     */
    function handleSignOut() {
        fadeScreen(() => {
            localStorage.removeItem('token');
            setToken(null);
        });
    }

    /**
     * Keep `token` state in sync with `localStorage` changes occurring
     * in other tabs/windows.
     */
    useEffect(() => {
        function onStorage(event: StorageEvent) {
            if (event.key === 'token') {
                setToken(localStorage.getItem('token')); // `null` when signed out
            }
        }
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);

    // Unauthenticated → show sign-in / create-account flow.
    if (!token) {
        return (
            <>
                <LoadingOverlayProvider>
                    <BannerProvider>
                        <AuthenticationPage onAuthenticate={handleAuthenticate} />
                        <div ref={screenOverlayRef} className="screen-overlay" />
                    </BannerProvider>
                </LoadingOverlayProvider>
            </>
        );
    }

    // Authenticated → decode the token payload and render the app.
    const { username } = parseToken();

    return (
        <>
            <LoadingOverlayProvider>
                <BannerProvider>
                    <App myUsername={username} handleSignOut={handleSignOut} />
                    <div ref={screenOverlayRef} className="screen-overlay" />
                </BannerProvider>
            </LoadingOverlayProvider>
        </>
    );
}

/**
 * Decode the JWT payload stored as "token" in `localStorage`.
 *
 * @throws Error when the token is missing or malformed.
 *
 * @returns The payload object: `{ subject: string; username: string }`.
 *
 * @notes
 * - The JWT format is `header.payload.signature` using Base64URL encoding.
 * - Only the payload segment is decoded and parsed.
 */
function parseToken() {
    const token = localStorage.getItem('token');
    if (!token) throw new Error('Missing token');

    // JWT format: header.payload.signature — decode only the payload.
    const tokenPayload = JSON.parse(atob(token.split('.')[1]));
    return tokenPayload as { subject: string; username: string };
}

/**
 * Mount the SPA into the root container.
 *
 * @routing
 * - If the current path looks like an asset path or is "/", no change is made.
 * - Otherwise, replace the history state to "/" to ensure CSR routes work on reload.
 */
const isPathAnAsset = /\/[^/]+\.[a-z0-9]+$/i.test(location.pathname);
if (!isPathAnAsset && location.pathname !== '/') {
    history.replaceState(null, '', '/');
}
ReactDOM.createRoot(document.getElementById('root')!).render(<Root />);
