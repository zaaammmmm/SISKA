import { NextRequest } from 'next/server';
import { resolveActiveStorageProvider } from '@/lib/cloudinary';
import { isFirebaseEmulatorMode } from '@/lib/firebase/admin';
import { checkRedisHealth } from '@/server/cache';
import { resolveAiServiceConfig } from '@/server/contracts/ai-service.contract';
import { jsonSuccess, resolveRequestId } from '@/server/errors/api-error';

// GET /api/v1/health
export async function GET(request: NextRequest) {
  const requestId = resolveRequestId(request);
  const aiConfig = resolveAiServiceConfig();
  const activeStorage = resolveActiveStorageProvider();
  const redisHealth = await checkRedisHealth();

  return jsonSuccess(
    {
      status: 'ok',
      service: 'siska-backend',
      apiVersion: 'v1',
      aiEngineMode: aiConfig.enabled
        ? 'remote_ai_service_rag'
        : 'local_firestore_rag',
      storageProvider:
        activeStorage === 'cloudinary'
          ? 'cloudinary'
          : isFirebaseEmulatorMode()
            ? 'firebase_emulator'
            : 'firebase_storage',
      cacheBackend: redisHealth.enabled
        ? `upstash_redis_${redisHealth.status}`
        : 'in_memory_fallback',
      timestamp: new Date().toISOString(),
    },
    requestId,
    200,
  );
}
