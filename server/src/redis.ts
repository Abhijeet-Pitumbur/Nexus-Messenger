// server/src/redis.ts

/**
 * Nexus Messenger — Redis client singleton.
 *
 * @overview
 * Centralizes Redis connectivity for the server process. Exposes a single
 * pre-configured client instance and an idempotent connect helper to ensure
 * the connection is established before issuing commands.
 */

import { createClient } from 'redis';

/**
 * Redis connection URL.
 *
 * @default
 * - "redis://localhost:6379" for local development.
 */
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

/**
 * Global Redis client instance.
 *
 * @note
 * - Always invoke {@link connectRedis} before using this client to guarantee
 *   an active connection.
 */
export const redis = createClient({ url: REDIS_URL });

/**
 * Ensure the global Redis client is connected.
 *
 * @behavior
 * - Idempotent. Establishes a connection only when the client is not open.
 *
 * @throws
 * - Propagates connection errors to the caller.
 *
 * @example
 * await connectRedis();
 * await redis.set('key', 'value');
 */
export async function connectRedis() {
    if (!redis.isOpen) {
        await redis.connect();
    }
}

/**
 * Log unexpected Redis errors for operational visibility.
 *
 * @note
 * - This listener does not attempt recovery; it surfaces diagnostics only.
 */
redis.on('error', (error) => console.error('Redis client emitted an error event: ', error));
