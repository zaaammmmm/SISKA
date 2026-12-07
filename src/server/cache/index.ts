// Barrel Export Modul Cache Redis SISKA

export {
  CACHE_TTL_SECONDS,
  bumpCacheVersion,
  getCacheVersion,
  getOrSetCache,
  invalidateCacheKeys,
  type GetOrSetCacheOptions,
} from '@/server/cache/cache-helper';
export {
  hashCachePart,
  redisKeys,
  resolveRedisKeyPrefix,
} from '@/server/cache/key-builder';
export {
  checkRedisHealth,
  getRedisClient,
  resolveRedisConfig,
  setRedisClientForTesting,
  type RedisClientLike,
  type RedisHealthStatus,
  type RedisRuntimeConfig,
  type RedisSetOptions,
  type RedisZAddItem,
  type RedisZRangeOptions,
} from '@/server/cache/redis-client';
