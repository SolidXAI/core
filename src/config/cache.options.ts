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
        // Fail fast while disconnected instead of hanging requests.
        disableOfflineQueue: true,
    });
    // Attach before connect; an unhandled 'error' event crashes the client and stops reconnects.
    client.on('error', (err) => logger.error(`Redis client error: ${err?.message}`, err?.stack));
    client.once('ready', () => { hasConnected = true; });
    await client.connect();
    return redisInsStore(client as RedisClientType);
}
