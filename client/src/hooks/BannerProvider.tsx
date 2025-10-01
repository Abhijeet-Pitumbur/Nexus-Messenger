// client/src/hooks/BannerProvider.tsx

/**
 * Nexus Messenger — Banner (toast) notification provider.
 *
 * @overview
 * Supplies a React context for ephemeral banners (toasts). Banners are rendered
 * via a portal at the document body level and automatically dismiss after a
 * configured duration. Only one banner is shown at a time; a new banner
 * replaces and restarts the timer.
 *
 * @usage
 * Wrap the application with <BannerProvider>. Consumers call `useBanner().showBanner(...)`
 * to display notifications.
 */

import React, { createContext, useContext, useMemo, useRef, useState, useCallback } from 'react';
import ReactDOM from 'react-dom';

type BannerType = 'error' | 'info';
type Banner = { type: BannerType; message: string };

type Context = {
    /**
     * Displays a banner for a limited duration. Subsequent calls replace the
     * current banner and reset the dismissal timer.
     */
    showBanner: (banner: Banner) => void;
};

const BannerContext = createContext<Context | null>(null);

/**
 * Hook for accessing the banner context.
 *
 * @throws If used outside of <BannerProvider>.
 */
export function useBanner() {
    const context = useContext(BannerContext);
    if (!context) throw new Error('"useBanner" must be used within "BannerProvider"');
    return context;
}

/**
 * Provider component responsible for banner lifecycle:
 * - Mounts and animates a banner container when a banner is shown.
 * - Auto-hides after ~4 seconds.
 * - Uses a portal to render at <body> for layering.
 */
export function BannerProvider({ children }: { children: React.ReactNode }) {
    const [banner, setBanner] = useState<Banner | null>(null);
    const [isMounted, setIsMounted] = useState(false);
    const [isVisible, setIsVisible] = useState(false);

    /** Dismissal timer ID; cleared and restarted on each show. */
    const hideBannerTimer = useRef<number | null>(null);

    /**
     * Shows a banner and schedules its dismissal.
     * Existing dismissal timers are cleared before starting a new one.
     */
    const showBanner = useCallback((nextValue: Banner) => {
        if (hideBannerTimer.current) {
            window.clearTimeout(hideBannerTimer.current);
            hideBannerTimer.current = null;
        }
        setBanner(nextValue);
        setIsMounted(true);
        // Defer to next frame to allow CSS transitions to apply.
        requestAnimationFrame(() => setIsVisible(true));
        hideBannerTimer.current = window.setTimeout(() => {
            setIsVisible(false);
            hideBannerTimer.current = null;
        }, 4000);
    }, []);

    const bannerAction = useMemo(() => ({ showBanner }), [showBanner]);

    return (
        <BannerContext.Provider value={bannerAction}>
            {children}
            {isMounted &&
                ReactDOM.createPortal(
                    <div className={`banner-container ${isVisible ? 'show-banner' : ''}`}>
                        {banner && (
                            <div
                                className={`banner ${banner.type}-banner`}
                                onMouseDown={(event) => event.preventDefault()}
                            >
                                {banner.message}
                            </div>
                        )}
                    </div>,
                    document.body,
                )}
        </BannerContext.Provider>
    );
}
