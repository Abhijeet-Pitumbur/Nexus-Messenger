// client/src/hooks/useModal.ts

/**
 * Nexus Messenger — Modal visibility hook.
 *
 * @overview
 * Provides imperative control for mounting/unmounting a modal and animating
 * its visibility. While a modal is mounted, page scrolling is disabled by
 * setting `document.body.style.overflow = 'hidden'`. Keyboard interactions are
 * handled uniformly:
 *  - Pressing Escape closes the modal.
 *  - Unmount occurs after the hide transition delay to allow CSS animations.
 *
 * @state
 * - `isMounted`: Modal subtree is present in the DOM when true.
 * - `isVisible`: CSS-visible flag; drives enter/exit transitions.
 *
 * @api
 * - `open()`  : Mounts (if needed) and triggers the show transition.
 * - `close()` : Triggers the hide transition; unmounts after a short delay.
 *
 * @usage
 * const modal = useModal();
 * modal.open();  // show
 * modal.close(); // hide
 */
import { useEffect, useState, useRef } from 'react';

export function useModal() {
    /** Controls whether the modal subtree is rendered. */
    const [isMounted, setIsMounted] = useState(false);
    /** Controls visibility/transitions for the mounted modal. */
    const [isVisible, setIsVisible] = useState(false);
    /** Stores the body's original overflow value for restoration on cleanup. */
    const bodyOverflowRef = useRef<string | null>(null);

    /**
     * Open the modal.
     * - Ensures the modal is mounted.
     * - Defers `isVisible` to the next frame for transition-friendly timing.
     */
    const open = () => {
        if (isMounted) {
            requestAnimationFrame(() => setIsVisible(true));
            return;
        }
        setIsMounted(true);
        requestAnimationFrame(() => setIsVisible(true));
    };

    /**
     * Close the modal.
     * - Starts the hide transition by setting `isVisible` to false.
     * - Unmount is handled by the effect below after a delay.
     */
    const close = () => setIsVisible(false);

    /**
     * Side effects that apply while the modal is mounted:
     * - Registers a global Escape key handler to close the modal.
     * - Disables page scrolling and restores it on cleanup.
     */
    useEffect(() => {
        if (!isMounted) return;

        function onKeyDown(event: KeyboardEvent) {
            if (event.key === 'Escape') close();
        }

        document.addEventListener('keydown', onKeyDown);

        bodyOverflowRef.current = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.body.style.overflow = bodyOverflowRef.current || '';
        };
    }, [isMounted]);

    /**
     * Unmount after hide animation completes.
     * The timeout must match the CSS transition duration (≈180 ms).
     */
    useEffect(() => {
        if (!isMounted || isVisible) return;
        const modalTimer = setTimeout(() => setIsMounted(false), 180);
        return () => clearTimeout(modalTimer);
    }, [isMounted, isVisible]);

    return { open, close, isMounted, isVisible };
}
