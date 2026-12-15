import { CacheModuleAsyncOptions } from '@nestjs/cache-manager';
import { Logger } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
// cache-manager-redis-yet, not cache-manager-redis-store. The latter stops at
// 3.0.1 and implements the cache-manager v4 store contract: it expects an
// options object and reads `options.ttl` in seconds. cache-manager v5 calls
// `store.set(key, value, ttl)` with a bare number of milliseconds, so that
// store found no `.ttl`, fell back to an unset default, and issued a plain
// `SET` - silently discarding every TTL passed anywhere in the app and leaving
// Redis keys that never expire. redis-yet implements the v5 contract and
// writes with `PX`, so millisecond TTLs land correctly.
import { redisInsStore } from 'cache-manager-redis-yet';
import { createClient, RedisClientType } from 'redis';
import { isRedisConfigured } from 'src/helpers/environment.helper';

export const CacheManagerOptions: CacheModuleAsyncOptions = {
    isGlobal: true,
    imports: [ConfigModule],
    useFactory: async (configService: ConfigService) => {

        // This defaults to in-memory cache
        if (!isRedisConfigured(configService)) {
            return {
                ttl: 0
            }
        }

        // If redis is configured we use that...
        const store = await createRedisStore(configService);
        return {
            store: () => store,
        };
    },
    inject: [ConfigService],
};

// Retries allowed before the first connect; after that, retry forever.
const REDIS_STARTUP_MAX_RETRIES = 10;
// Longest a cache call may wait, e.g. while queued during a reconnect. Override with REDIS_COMMAND_TIMEOUT_MS.
const DEFAULT_REDIS_COMMAND_TIMEOUT_MS = 3000;
const TIMED_STORE_OPS = new Set(['get', 'set', 'del', 'mget', 'mset', 'mdel', 'keys', 'reset', 'ttl']);

async function createRedisStore(configService: ConfigService<Record<string, unknown>, false>) {
    const logger = new Logger('RedisCache');
    let hasConnected = false;
    const client = createClient({
        socket: {
            host: configService.get<string>('REDIS_HOST'),
            port: parseInt(configService.get<string>('REDIS_PORT')!),
            // Fail boot if Redis is unreachable; once connected, retry forever, backing off up to 3s.
            reconnectStrategy: (retries, cause) =>
                !hasConnected && retries >= REDIS_STARTUP_MAX_RETRIES
                    ? new Error(`Redis unreachable at startup: ${cause?.message}`)
                    : Math.min(retries * 100, 3000),
        },
        // Ping every 30s to detect dead connections.
        pingInterval: 30000,
        // The offline queue stays on: commands issued while reconnecting wait and run
        // once Redis is back, so short restarts are absorbed. withCommandTimeout caps
        // how long a caller waits, so a long outage fails requests instead of hanging them.
    });
    // Attach before connect; an unhandled 'error' event crashes the client and stops reconnects.
    client.on('error', (err) => logger.error(`Redis client error: ${err?.message}`, err?.stack));
    client.once('ready', () => { hasConnected = true; });
    await client.connect();
    const timeoutMs =
        parseInt(configService.get<string>('REDIS_COMMAND_TIMEOUT_MS') ?? '', 10) ||
        DEFAULT_REDIS_COMMAND_TIMEOUT_MS;
    return withCommandTimeout(redisInsStore(client as RedisClientType), timeoutMs);
}

function withTimeout<T>(promise: Promise<T>, ms: number, op: string): Promise<T> {
    let timer: NodeJS.Timeout;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Redis ${op} timed out after ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Puts a time limit on the store's Redis operations. A timed-out call rejects
// (callers see an error, never a silent miss); the command itself is not
// cancelled and still runs once Redis reconnects. Other properties pass through.
function withCommandTimeout<S extends object>(store: S, ms: number): S {
    return new Proxy(store, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof prop !== 'string' || !TIMED_STORE_OPS.has(prop) || typeof value !== 'function') {
                return value;
            }
            return (...args: unknown[]) =>
                withTimeout(Promise.resolve(value.apply(target, args)), ms, prop);
        },
    });
}
