/**
 * Loads TensorFlow.js from the jsDelivr CDN at runtime, pinned to one version.
 * It is NOT an npm dependency (it would add ~100 MB to node_modules). Only the
 * training page and the "learned model" detector need it; everything else works
 * offline.
 */

export const TFJS_VERSION = '4.22.0';
export const TFJS_URL = `https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@${TFJS_VERSION}/dist/tf.min.js`;

/**
 * TF.js has no npm types here (by design), so its API is typed as `any` at this
 * single boundary. All shapes and maths around it live in tested modules.
 */
export type Tf = any;

let loading: Promise<Tf> | null = null;

export function loadTf(timeoutMs = 30000): Promise<Tf> {
  const w = window as unknown as { tf?: Tf };
  if (w.tf) return Promise.resolve(w.tf);
  if (loading) return loading;
  loading = new Promise<Tf>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TFJS_URL;
    script.crossOrigin = 'anonymous';
    script.async = true;
    const timer = setTimeout(() => fail(new Error('timed out')), timeoutMs);
    const fail = (err: unknown) => {
      clearTimeout(timer);
      loading = null;
      script.remove();
      reject(new Error(`Could not load TensorFlow.js ${TFJS_VERSION} from the CDN (${err instanceof Error ? err.message : 'network error'}). Check your internet connection. Only training and the learned model need this download.`));
    };
    script.onload = async () => {
      clearTimeout(timer);
      if (!w.tf) return fail(new Error('script loaded but tf is missing'));
      try {
        await w.tf.ready();
      } catch {
        /* backend init issues surface later with a clearer error */
      }
      console.info(`[bat-mode] TensorFlow.js ${w.tf.version?.tfjs ?? TFJS_VERSION} loaded, backend: ${w.tf.getBackend?.()}`);
      resolve(w.tf);
    };
    script.onerror = () => fail(new Error('network error'));
    document.head.append(script);
  });
  return loading;
}
