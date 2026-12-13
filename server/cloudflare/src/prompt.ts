// The Main portrait's prompts (research/private_main_avatar/ANALYSIS.md, "style by example").
// 1. DESCRIBE goes to a vision model with the photo and returns a short description of this person, then a last line
//    "HAIR: <type>" that picks the three team avatars sent as examples (examples.ts).
// 2. prompt() goes to the drawing model with the photo (image 1) and those examples (images 2–4): draw this person in
//    the examples' style. It names no feature for everyone (naming glasses makes the model draw them on everyone): the
//    description names what this person has, and the IF_NAMED sentences are added only when it names them.

export const HAIRS = ['short', 'bob', 'long', 'curly', 'bald', 'tied', 'covered'] as const;
export type Hair = (typeof HAIRS)[number];

export const DESCRIBE =
  'Write a drawing brief for an illustrator who will redraw this photo as a black-and-white line portrait that must ' +
  'look like this specific person. Describe only what is visible, in 60 to 90 words, as one paragraph that begins ' +
  '"The person". Cover: apparent age group and gender presentation; face shape (width, jaw, chin); hair (length, ' +
  'parting, the direction it falls or sweeps, volume, texture, light or dark); eyebrows; eyes (open, narrowed or ' +
  'smiling; creases if visible); nose; mouth (closed or open, smile, whether teeth show); any glasses, facial hair, ' +
  'earrings or headwear that are present; the clothing at the neck. Name only things that are present: never mention ' +
  'something that is absent. Do not guess identity or ethnicity, and do not describe the background.\n\n' +
  'After the paragraph, on a new last line, write "HAIR: " and exactly one of these words: short (short or ' +
  'medium-length hair that stays above the jaw line, including swept-back, side-parted or tousled styles), bob (hair ' +
  'cut to about chin length all around), long (loose hair that reaches the shoulders or lower), curly (curly or coily ' +
  'hair or an afro), bald (bald, shaved or a buzz cut), tied (hair in a bun, ponytail or braids, or tied back), covered ' +
  '(a headscarf, hat or hood hides the hair).';

/** The vision model's answer: the description as one plain paragraph ('' if it isn't one: a refusal, empty, cut
 *  off) and the hair type from the last line ('short' when it is missing or not one of HAIRS). */
export function readDescription(text: unknown): { description: string; hair: Hair } {
  if (typeof text !== 'string') return { description: '', hair: 'short' };
  const named = /HAIR:\s*\**\s*([a-z]+)/i.exec(text)?.[1].toLowerCase() ?? '';
  const hair = (HAIRS as readonly string[]).includes(named) ? (named as Hair) : 'short';
  // Markdown emphasis, headings and quote marks are dropped; the text must then start with "The person".
  const t = text.replace(/\n?\s*\**HAIR:[\s\S]*$/i, '').replace(/[*_#`"“”]/g, '').replace(/\s+/g, ' ').trim();
  if (!t.startsWith('The person') || t.length < 40) return { description: '', hair };
  return { description: t.length > 900 ? t.slice(0, t.lastIndexOf('.', 900) + 1) : t, hair };
}

const STYLE =
  'Image 1 is a photo of a person. Images 2, 3 and 4 show three other people drawn as 50 by 50 stitch knitting ' +
  'portraits: one-bit black-and-white pixel art where every square block is one stitch. Draw the person from image 1 ' +
  'as a new portrait in exactly the style of images 2 to 4: the same square block size, one fiftieth of the image ' +
  'width; the same framing, with the head large in the middle and the top of the shoulders at the bottom; a white ' +
  'background; an open white face with a black outline one block thick; eyebrows, eyes, nose and mouth made of a ' +
  'few blocks each; hair as black block shapes with a few white gaps. Take the hair only from image 1: its outline, ' +
  'length, parting, direction and texture. Keep this person\'s own face shape and expression, and take nothing else ' +
  'from images 2 to 4. Only pure black and white blocks: no grey, shading, grid lines or text. Do not draw a frame ' +
  'or border: the white background runs to the edges of the image.';
// Added only when the description names the feature (see the header).
const IF_NAMED: [string, string][] = [
  ['(eye)?glasses', 'Draw the glasses from the photo as black frames one block thick, with the eyes visible inside.'],
  ['beard|stubble|must?ache|goatee|facial hair', 'Draw the facial hair from the photo as solid black blocks.'],
  ['hijab|headscarf|head scarf|turban|hat|cap|beanie|hood',
    'Draw the headwear from the photo as one solid black shape with a black outline.'],
];

/** Whether the description names a feature (a regex alternation); "no glasses", "without any glasses" don't count. */
export function mentions(description: string, term: string): boolean {
  const kept = description.replace(new RegExp(`\\b(no|without|not wearing)\\s+(\\w+\\s+){0,2}(${term})\\b`, 'gi'), '');
  return new RegExp(`\\b(${term})\\b`, 'i').test(kept);
}

/** The drawing prompt, with the description when there is one (without it, the photo alone guides the drawing). */
export function prompt(description: string): string {
  const draw = [STYLE, ...IF_NAMED.filter(([term]) => mentions(description, term)).map(([, line]) => line)].join(' ');
  return [draw, description].filter(Boolean).join('\n\n');
}
