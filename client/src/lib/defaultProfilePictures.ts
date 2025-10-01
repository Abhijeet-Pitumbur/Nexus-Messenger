// client/src/lib/defaultProfilePictures.ts

/**
 * Nexus Messenger — Default profile picture resolver.
 *
 * @overview
 * Provides a deterministic fallback avatar for a username by mapping the first
 * letter (A–Z) to a bundled image asset. Assets are imported eagerly using
 * Vite's `import.meta.glob` with the `?url` query to produce optimized URLs.
 *
 * @behavior
 * - If the username does not start with an ASCII letter A–Z, a fallback letter
 *   is used.
 * - If the expected asset is missing at build time, the first available asset
 *   in the import map is returned.
 *
 * @assets
 * - Files are expected at: `../assets/default-profile-pictures/profile-picture-<A-Z>.png`
 */

// Eagerly import URLs for A–Z assets (e.g., profile-picture-A.png).
const defaultProfilePictures = import.meta.glob(
    '../assets/default-profile-pictures/profile-picture-*.png',
    {
        eager: true,
        import: 'default',
        query: '?url',
    },
) as Record<string, string>;

/** Fallback letter used when the first character is not in [A–Z]. */
const FALLBACK_FIRST_LETTER = 'A';

/**
 * Extracts the uppercase first letter from a username, constrained to [A–Z].
 * Returns the fallback letter if the username is empty or starts with a non-letter.
 *
 * @param username - Display name to inspect.
 * @returns Single uppercase letter A–Z, or the fallback letter.
 */
function getFirstLetterOfUsername(username: string | undefined | null): string {
    const firstCharacter = (username?.trim?.()[0] || '').toUpperCase();
    return /^[A-Z]$/.test(firstCharacter) ? firstCharacter : FALLBACK_FIRST_LETTER;
}

/**
 * Resolves the URL for the default profile picture for a given username.
 *
 * @lookup
 * - Matches an entry whose file path ends with `profile-picture-<Letter>.png`.
 * - Falls back to the first available asset when no match exists.
 *
 * @param username - Display name used to compute the representative letter.
 * @returns Resolved asset URL string.
 */
export function getDefaultProfilePicture(username: string): string {
    const firstLetter = getFirstLetterOfUsername(username);

    // Import map keys look like ".../profile-picture-A.png".
    const profilePicture = Object.entries(defaultProfilePictures).find(([filePath]) =>
        filePath.endsWith(`profile-picture-${firstLetter}.png`),
    );

    return profilePicture ? profilePicture[1] : Object.values(defaultProfilePictures)[0]!;
}
