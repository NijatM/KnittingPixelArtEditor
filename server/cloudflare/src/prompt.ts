// The fixed prompt for the Main portrait. The browser sends only enumerated attributes (from its own face
// analysis); each one adds a fixed sentence from this file, so no text from the page reaches the model.
// Image 0 is the person's square crop, image 1 the style reference (one of the team characters).

export const FACIAL = ['none', 'moustache', 'goatee', 'beard'] as const;
export type Facial = (typeof FACIAL)[number];
export interface Attributes { glasses: boolean; facial: Facial }

const INTRO =
  'Redraw the person from image 0 as a single head-and-shoulders black-and-white pixel portrait. Use image 1 only for ' +
  'the drawing style: crisp stair-step clusters, thin contours, clean white space, and simple feature shapes. Image 1 ' +
  'is a different person: take nothing else from it.';

const COPY =
  'Copy the person in image 0 faithfully: face shape and proportions, hairstyle and hair length, eye shape, expression, ' +
  'gender presentation, and viewpoint. Draw only what is visible in image 0, and keep each visible feature at its real ' +
  'size and shape. Do not add anything that image 0 does not show. Keep the expression of image 0 exactly: eyes open ' +
  'or closed as they are, and the same mouth shape.';

const GLASSES =
  'The person wears glasses: keep the frame shape from image 0, with open white lenses and the eyes visible inside.';

const FACIAL_HAIR: Record<Facial, string> = {
  none: '',
  moustache: 'The person has a moustache: draw it with the shape it has in image 0.',
  goatee: 'The person has facial hair on the chin: draw it with the shape it has in image 0.',
  beard: 'The person has facial hair along the jaw, chin and upper lip: draw it with the same coverage and darkness as in image 0.',
};

const GRID =
  'Draw on an invisible 50-by-50 grid of square blocks: every black or white area is made of whole blocks, each one ' +
  'fiftieth of the image width. No line is thinner than one block. Draw each eye at least two blocks wide, leave at ' +
  'least one white block between each eye and any glasses rim or brow, and make the mouth at least three blocks wide. ' +
  'Leave a margin of two or three blocks above and beside the hair, with simple shoulders at the bottom. Keep the ' +
  'face mostly white with a few decisive marks. Simplify photographic shadows, reflections, and clothing texture ' +
  'into clear shapes. Use only opaque black and white, with a white background. Omit text, dither, gray, borders, ' +
  'and visible grid lines. Return one square portrait.';

export function prompt(a: Attributes): string {
  const person = [COPY, a.glasses ? GLASSES : '', FACIAL_HAIR[a.facial]].filter(Boolean).join(' ');
  return [INTRO, person, GRID].join('\n\n');
}
