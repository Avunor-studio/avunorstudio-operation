import {
  BlobNotFoundError,
  del as blobDel,
  get as blobGet,
  put as blobPut,
} from '@vercel/blob';

function isBlobNotFoundError(err: unknown): boolean {
  if (err instanceof BlobNotFoundError) {
    return true;
  }
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; status?: unknown; statusCode?: unknown; message?: unknown };
    if (rec.name === 'BlobNotFoundError') return true;
    if (rec.status === 404 || rec.statusCode === 404) return true;
    if (
      typeof rec.message === 'string' &&
      (rec.message.includes('BlobNotFoundError') ||
        rec.message.toLowerCase().includes('blob does not exist') ||
        rec.message.includes('404'))
    ) {
      return true;
    }
  }
  return false;
}

export interface StorageObject {
  body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
  httpMetadata?: { contentType?: string };
}

export interface StorageBucket {
  get(key: string): Promise<StorageObject | null>;
  put(
    key: string,
    value: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array> | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<void>;
  delete(key: string): Promise<void>;
}

async function toUint8Array(
  value: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array> | string,
): Promise<Uint8Array> {
  if (typeof value === 'string') {
    return new TextEncoder().encode(value);
  }
  if (value instanceof Uint8Array) {
    return value.slice();
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  return new Uint8Array(await new Response(value).arrayBuffer());
}

export function createVercelBlobBucket(token?: string): StorageBucket {
  const trimmedToken = token?.trim();

  if (trimmedToken) {
    return {
      async get(key: string): Promise<StorageObject | null> {
        let res;
        try {
          res = await blobGet(key, {
            access: 'private',
            token: trimmedToken,
          });
        } catch (err) {
          if (isBlobNotFoundError(err)) {
            return null;
          }
          throw err;
        }
        if (!res || res.statusCode !== 200 || !res.stream) {
          return null;
        }
        const stream = res.stream;
        return {
          body: stream,
          arrayBuffer: () => new Response(stream).arrayBuffer(),
          httpMetadata: { contentType: res.blob.contentType },
        };
      },

      async put(
        key: string,
        value: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array> | string,
        options?: { httpMetadata?: { contentType?: string } },
      ): Promise<void> {
        const body =
          value instanceof Uint8Array
            ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            : value;
        await blobPut(key, body, {
          access: 'private',
          contentType: options?.httpMetadata?.contentType,
          addRandomSuffix: false,
          allowOverwrite: true,
          token: trimmedToken,
        });
      },

      async delete(key: string): Promise<void> {
        try {
          await blobDel(key, { token: trimmedToken });
        } catch (err) {
          if (isBlobNotFoundError(err)) {
            return;
          }
          throw err;
        }
      },
    };
  }

  // Process-local in-memory fallback for local dev without BLOB_READ_WRITE_TOKEN and tests
  const memoryStore = new Map<string, { bytes: Uint8Array; contentType?: string }>();

  return {
    async get(key: string): Promise<StorageObject | null> {
      const entry = memoryStore.get(key);
      if (!entry) {
        return null;
      }
      const copy = entry.bytes.slice();
      return {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        }),
        arrayBuffer: async () => entry.bytes.slice().buffer,
        httpMetadata: entry.contentType ? { contentType: entry.contentType } : undefined,
      };
    },

    async put(
      key: string,
      value: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array> | string,
      options?: { httpMetadata?: { contentType?: string } },
    ): Promise<void> {
      const bytes = await toUint8Array(value);
      memoryStore.set(key, {
        bytes,
        contentType: options?.httpMetadata?.contentType,
      });
    },

    async delete(key: string): Promise<void> {
      memoryStore.delete(key);
    },
  };
}
