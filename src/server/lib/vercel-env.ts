import { createVercelBlobBucket } from './storage.js';

export function createVercelEnv(
  source: Record<string, string | undefined> = process.env,
): Env {
  const appUrl = (
    source.APP_URL ||
    (source.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${source.VERCEL_PROJECT_PRODUCTION_URL}`
      : source.VERCEL_URL
        ? `https://${source.VERCEL_URL}`
        : 'http://localhost:5173')
  )
    .trim()
    .replace(/\/+$/, '');

  return {
    APP_URL: appUrl,
    DATABASE_URL: source.DATABASE_URL,
    CLERK_SECRET_KEY: source.CLERK_SECRET_KEY,
    OWNER_BOOTSTRAP_EMAIL: source.OWNER_BOOTSTRAP_EMAIL,
    DEV_BYPASS_AUTH: source.DEV_BYPASS_AUTH,
    GEMINI_MODEL: source.GEMINI_MODEL || 'gemini-2.5-flash',
    GOOGLE_OAUTH_CLIENT_ID: source.GOOGLE_OAUTH_CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET: source.GOOGLE_OAUTH_CLIENT_SECRET,
    GOOGLE_OAUTH_REDIRECT_URI: source.GOOGLE_OAUTH_REDIRECT_URI,
    GOOGLE_CLOUD_PROJECT_ID: source.GOOGLE_CLOUD_PROJECT_ID,
    OAUTH_ENCRYPTION_KEY: source.OAUTH_ENCRYPTION_KEY,
    RESEND_API_KEY: source.RESEND_API_KEY,
    EMAIL_FROM: source.EMAIL_FROM,
    WHATSAPP_PHONE_NUMBER_ID: source.WHATSAPP_PHONE_NUMBER_ID,
    WHATSAPP_ACCESS_TOKEN: source.WHATSAPP_ACCESS_TOKEN,
    WHATSAPP_TEMPLATE_NAME: source.WHATSAPP_TEMPLATE_NAME,
    CRON_SECRET: source.CRON_SECRET,
    BLOB_READ_WRITE_TOKEN: source.BLOB_READ_WRITE_TOKEN,
    STUDIO_FILES: createVercelBlobBucket(source.BLOB_READ_WRITE_TOKEN),
  };
}
