// client/src/hooks/LoadingOverlayProvider.tsx

/**
 * Nexus Messenger — Global loading overlay provider.
 *
 * @overview
 * Supplies a React context for showing a full-screen loading overlay while one
 * or more asynchronous tasks are in progress. The overlay appears when the
 * internal task counter is greater than zero and hides when the counter returns
 * to zero. Multiple concurrent tasks are supported.
 *
 * @api
 * - `show()`        Increment the task counter; overlay becomes visible.
 * - `hide()`        Decrement the task counter; overlay hides when the count reaches zero.
 * - `withOverlay()` Run an async function while automatically managing the overlay.
 *
 * @rendering
 * The overlay is rendered via a portal at the document body level and uses a
 * Lottie animation with a fixed message ("Uploading…").
 */

import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import ReactDOM from 'react-dom';
import Lottie from 'lottie-react';
import loadingAnimation from '../assets/loading-animation.json';

type Context = {
    /** Shows the overlay by incrementing the internal task counter. */
    show: () => void;
    /** Hides the overlay by decrementing the internal task counter (bounded at 0). */
    hide: () => void;
    /**
     * Executes an asynchronous operation while showing the overlay.
     * The overlay is shown before the operation and hidden in a finally block.
     *
     * @param task - Asynchronous function to execute.
     * @returns Result of the provided function.
     */
    withOverlay: <T>(task: () => Promise<T>) => Promise<T>;
};

const LoadingOverlayContext = createContext<Context | null>(null);

/**
 * Hook for accessing the loading overlay context.
 *
 * @throws If used outside of <LoadingOverlayProvider>.
 */
export function useLoadingOverlay() {
    const context = useContext(LoadingOverlayContext);
    if (!context)
        throw new Error('"useLoadingOverlay" must be used within "LoadingOverlayProvider"');
    return context;
}

/**
 * Provider component that manages a full-screen loading overlay.
 * - The overlay becomes visible when `tasksCount > 0`.
 * - Mounts the portal container lazily and keeps it mounted until the hide
 *   transition completes.
 */
export function LoadingOverlayProvider({ children }: { children: React.ReactNode }) {
    /** Number of active tasks; controls overlay visibility. */
    const [tasksCount, setTasksCount] = useState(0);

    /** Whether the overlay container is present in the DOM. */
    const [isMounted, setIsMounted] = useState(false);

    /** Whether the overlay is currently visible (drives CSS transitions). */
    const [isVisible, setIsVisible] = useState(false);

    /**
     * Visibility management:
     * - When `tasksCount` transitions from 0 → >0, ensure the container is mounted and visible.
     * - When `tasksCount` transitions to 0, start the hide transition and unmount after it ends.
     */
    useEffect(() => {
        if (tasksCount > 0) {
            if (!isMounted) setIsMounted(true);
            requestAnimationFrame(() => setIsVisible(true));
            return;
        }
        if (isMounted) {
            setIsVisible(false);
            const overlayTimer = setTimeout(() => setIsMounted(false), 400);
            return () => clearTimeout(overlayTimer);
        }
    }, [tasksCount, isMounted]);

    /**
     * Memoized overlay actions. `withOverlay` ensures the counter is updated in
     * a `finally` block to avoid leaks on errors or early returns.
     */
    const overlayActions = useMemo<Context>(
        () => ({
            show: () => setTasksCount((count) => count + 1),
            hide: () => setTasksCount((count) => Math.max(0, count - 1)),
            withOverlay: async (task) => {
                setTasksCount((count) => count + 1);
                try {
                    return await task();
                } finally {
                    setTasksCount((count) => Math.max(0, count - 1));
                }
            },
        }),
        [],
    );

    return (
        <LoadingOverlayContext.Provider value={overlayActions}>
            {children}
            {isMounted &&
                ReactDOM.createPortal(
                    <div className={`loading-overlay ${isVisible ? 'show-overlay' : ''}`}>
                        <div className="loading-animation-container">
                            <Lottie
                                animationData={loadingAnimation}
                                loop
                                autoplay
                                className="loading-animation"
                            />
                            <div className="loading-animation-text">Uploading…</div>
                        </div>
                    </div>,
                    document.body,
                )}
        </LoadingOverlayContext.Provider>
    );
}
