import type { StorageBucket } from './lib/storage';

declare global {
  interface Env {
    APP_URL?: string;
    DATABASE_URL?: string;
    CLERK_SECRET_KEY?: string;
    OWNER_BOOTSTRAP_EMAIL?: string;
    DEV_BYPASS_AUTH?: string;
    GEMINI_MODEL?: string;
    GOOGLE_OAUTH_CLIENT_ID?: string;
    GOOGLE_OAUTH_CLIENT_SECRET?: string;
    GOOGLE_OAUTH_REDIRECT_URI?: string;
    GOOGLE_CLOUD_PROJECT_ID?: string;
    OAUTH_ENCRYPTION_KEY?: string;
    RESEND_API_KEY?: string;
    EMAIL_FROM?: string;
    WHATSAPP_PHONE_NUMBER_ID?: string;
    WHATSAPP_ACCESS_TOKEN?: string;
    WHATSAPP_TEMPLATE_NAME?: string;
    CRON_SECRET?: string;
    BLOB_READ_WRITE_TOKEN?: string;
    STUDIO_FILES: StorageBucket;
    ASSETS?: { fetch(request: Request): Promise<Response> };
  }
}

export {};
