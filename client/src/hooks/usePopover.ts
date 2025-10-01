// client/src/hooks/usePopover.ts

/**
 * Nexus Messenger — Popover controller hook.
 *
 * @overview
 * Manages open/close state for a popover and wires up outside-click and
 * Escape-to-close behaviors. Consumers attach the returned `anchorRef` to the
 * control element (e.g., button) and `containerRef` to the popover element.
 *
 * @api
 * - `isOpen`      : Current open/closed state.
 * - `toggle()`    : Toggle visibility.
 * - `close()`     : Close programmatically.
 * - `anchorRef`   : Ref for the anchor element that triggers the popover.
 * - `containerRef`: Ref for the popover container element.
 *
 * @behavior
 * - Clicking outside of both anchor and container closes the popover.
 * - Pressing Escape closes the popover.
 */
import { useEffect, useRef, useState } from 'react';

export function usePopover() {
    /** Visibility flag for the popover. */
    const [isOpen, setIsOpen] = useState(false);
    /** Anchor element (e.g., the button that toggles the popover). */
    const anchorRef = useRef<HTMLDivElement | null>(null);
    /** Popover container element. */
    const containerRef = useRef<HTMLDivElement | null>(null);

    /** Toggle visibility. */
    const toggle = () => setIsOpen((value) => !value);
    /** Close explicitly. */
    const close = () => setIsOpen(false);

    /**
     * Global listeners applied only while the popover is open:
     * - Outside mouse click: closes when the target is not within the anchor
     *   or the container.
     * - Escape key: closes immediately.
     */
    useEffect(() => {
        if (!isOpen) return;

        function onMouseDown(event: MouseEvent) {
            const target = event.target as Node;
            if (anchorRef.current?.contains(target)) return;
            if (containerRef.current?.contains(target)) return;
            setIsOpen(false);
        }

        function onKeyDown(event: KeyboardEvent) {
            if (event.key === 'Escape') setIsOpen(false);
        }

        document.addEventListener('mousedown', onMouseDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onMouseDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [isOpen]);

    return { isOpen, toggle, close, anchorRef, containerRef };
}
