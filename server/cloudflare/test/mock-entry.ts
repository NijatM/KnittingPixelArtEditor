// Local tests only (wrangler.test.jsonc): the real Worker with a fake model in place of Workers AI. The fake reads
// the requests the Worker built, so the tests can check what would reach the models: the vision model answers with a
// fixed description and hair type (or fails in mode 'nodesc'), the drawing model with the crop itself as the "drawing".
import worker from '../src/index';
import type { Env } from '../src/env';
import { PortraitQuota as Quota } from '../src/quota';

export class PortraitQuota extends Quota {
  /** Test only: drawings on an earlier UTC day, for the 31-day cap. */
  seedDay(day: string, drawings: number) {
    this.sql.exec('INSERT INTO days (day, drawings) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET drawings = excluded.drawings', day, drawings);
  }
}

type Mode = 'ok' | 'slow' | 'fail' | 'exhausted' | 'nodesc';
let mode: Mode = 'ok';
let last: Record<string, string | number> | null = null;
let lastDescribe: Record<string, string | number> | null = null;
const FAKE_DESCRIPTION = 'The person is a test subject with short dark hair and an open smile.';

type Message = { content: { type: string; text?: string; image_url?: { url: string } }[] };
const fakeAI = {
  async run(model: string, input: { multipart: { body: ReadableStream; contentType: string }; messages?: Message[] }) {
    if (input.messages) {
      const parts = input.messages[0].content;
      lastDescribe = { model, text: parts.find(p => p.type === 'text')?.text ?? '',
        image: parts.find(p => p.type === 'image_url')?.image_url?.url.length ?? -1 };
      if (mode === 'nodesc') throw new Error('mock vision failure');
      return { choices: [{ message: { content: `${FAKE_DESCRIPTION}\n\n**HAIR:** Curly` } }] };
    }
    const form = await new Response(input.multipart.body, { headers: { 'Content-Type': input.multipart.contentType } }).formData();
    const size = (k: string) => (form.get(k) as unknown as Blob | null)?.size ?? -1;
    last = { model, prompt: String(form.get('prompt')), width: String(form.get('width')), height: String(form.get('height')),
      seed: String(form.get('seed')), steps: String(form.get('steps')), photo: size('input_image_0'),
      examples: [1, 2, 3].map(i => size(`input_image_${i}`)).join(' '), extra: size('input_image_4') };
    await new Promise(r => setTimeout(r, mode === 'slow' ? 1500 : 200));
    if (mode === 'fail') throw new Error('3010: mock model failure');
    if (mode === 'exhausted') throw new Error('4006: you have used up your daily free allocation of 10,000 neurons');
    const photo = new Uint8Array(await (form.get('input_image_0') as unknown as Blob).arrayBuffer());
    let bin = '';
    for (const b of photo) bin += String.fromCharCode(b);
    return { image: btoa(bin) };
  },
};

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(req.url);
    if (url.pathname === '/__mock/mode') { mode = url.searchParams.get('m') as Mode; return new Response('ok'); }
    if (url.pathname === '/__mock/last') return Response.json(last);
    if (url.pathname === '/__mock/describe') return Response.json(lastDescribe);
    if (url.pathname === '/__mock/seed') {
      const day = new Date(Date.now() - Number(url.searchParams.get('ago')) * 24 * 3600e3).toISOString().slice(0, 10);
      const stub = env.QUOTA.get(env.QUOTA.idFromName('global')) as unknown as DurableObjectStub<PortraitQuota>;
      await stub.seedDay(day, Number(url.searchParams.get('n')));
      return new Response('ok');
    }
    return worker.fetch(req, { ...env, AI: fakeAI as unknown as Ai }, ctx);
  },
} satisfies ExportedHandler<Env>;
