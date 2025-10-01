type EnvLike = Readonly<{
    VITE_API_BASE_URL?: string;
    VITE_WEBSOCKET_URL?: string;
}>;

function getViteEnv(): EnvLike | undefined {
    try {
        const maybeEnv = new Function(
            'try { return import.meta && import.meta.env } catch { return undefined }',
        )() as unknown;
        if (maybeEnv && typeof maybeEnv === 'object') {
            const env = maybeEnv as Record<string, unknown>;
            return {
                VITE_API_BASE_URL:
                    typeof env.VITE_API_BASE_URL === 'string' ? env.VITE_API_BASE_URL : undefined,
                VITE_WEBSOCKET_URL:
                    typeof env.VITE_WEBSOCKET_URL === 'string' ? env.VITE_WEBSOCKET_URL : undefined,
            };
        }
    } catch {
        // Ignore silently.
    }
    return undefined;
}

function getProcessEnv(): EnvLike {
    const processEnv = (globalThis as unknown as { process?: { env?: Record<string, unknown> } })
        .process?.env;
    return {
        VITE_API_BASE_URL:
            typeof processEnv?.VITE_API_BASE_URL === 'string'
                ? (processEnv!.VITE_API_BASE_URL as string)
                : undefined,
        VITE_WEBSOCKET_URL:
            typeof processEnv?.VITE_WEBSOCKET_URL === 'string'
                ? (processEnv!.VITE_WEBSOCKET_URL as string)
                : undefined,
    };
}

const env = getViteEnv() || getProcessEnv();
const hostname = (typeof window !== 'undefined' && window.location?.hostname) || 'localhost';
const protocol = (typeof window !== 'undefined' && window.location?.protocol) || 'http:';

export const API_BASE_URL: string = env.VITE_API_BASE_URL || `${protocol}//${hostname}:3000`;
export const WEBSOCKET_URL: string = env.VITE_WEBSOCKET_URL || `ws://${hostname}:3001`;
