// Local tests only (wrangler.test.jsonc): the real Worker with a fake model in place of Workers AI. The fake reads
// the multipart request the Worker built, so the tests can check what would reach the model, and answers with the
// style reference itself as the "drawing" (a real 384 px portrait for the page's converter).
import worker from '../src/index';
import type { Env } from '../src/env';
import { PortraitQuota as Quota } from '../src/quota';

export class PortraitQuota extends Quota {
  /** Test only: drawings on an earlier UTC day, for the 31-day cap. */
  seedDay(day: string, drawings: number) {
    this.sql.exec('INSERT INTO days (day, drawings) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET drawings = excluded.drawings', day, drawings);
  }
}

type Mode = 'ok' | 'slow' | 'fail' | 'exhausted';
let mode: Mode = 'ok';
let last: Record<string, string | number> | null = null;

const fakeAI = {
  async run(model: string, input: { multipart: { body: ReadableStream; contentType: string } }) {
    const form = await new Response(input.multipart.body, { headers: { 'Content-Type': input.multipart.contentType } }).formData();
    const size = (k: string) => (form.get(k) as unknown as Blob | null)?.size ?? -1;
    last = { model, prompt: String(form.get('prompt')), width: String(form.get('width')), height: String(form.get('height')),
      seed: String(form.get('seed')), photo: size('input_image_0'), style: size('input_image_1'), extra: size('input_image_2') };
    await new Promise(r => setTimeout(r, mode === 'slow' ? 1500 : 200));
    if (mode === 'fail') throw new Error('3010: mock model failure');
    if (mode === 'exhausted') throw new Error('4006: you have used up your daily free allocation of 10,000 neurons');
    const style = new Uint8Array(await (form.get('input_image_1') as unknown as Blob).arrayBuffer());
    let bin = '';
    for (const b of style) bin += String.fromCharCode(b);
    return { image: btoa(bin) };
  },
};

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(req.url);
    if (url.pathname === '/__mock/mode') { mode = url.searchParams.get('m') as Mode; return new Response('ok'); }
    if (url.pathname === '/__mock/last') return Response.json(last);
    if (url.pathname === '/__mock/seed') {
      const day = new Date(Date.now() - Number(url.searchParams.get('ago')) * 24 * 3600e3).toISOString().slice(0, 10);
      const stub = env.QUOTA.get(env.QUOTA.idFromName('global')) as unknown as DurableObjectStub<PortraitQuota>;
      await stub.seedDay(day, Number(url.searchParams.get('n')));
      return new Response('ok');
    }
    return worker.fetch(req, { ...env, AI: fakeAI as unknown as Ai }, ctx);
  },
} satisfies ExportedHandler<Env>;
