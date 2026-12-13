// The team avatars sent with each photo as style examples (images 2–4), three per hair type: the drawing model copies
// the hair of its examples, so a guest gets examples with hair like theirs. A bald guest or one whose hair is covered
// gets the bald ones (the headwear sentence in prompt.ts draws the covering). Built by tools/make-examples.mjs from
// public/avatars/library-50.json; chosen in research/private_main_avatar/ANALYSIS.md ("style by example").
import afro from '../assets/examples/afro.png';
import asymbob from '../assets/examples/asymbob.png';
import baldstache from '../assets/examples/baldstache.png';
import bluntbob from '../assets/examples/bluntbob.png';
import braid from '../assets/examples/braid.png';
import buzzbeard from '../assets/examples/buzzbeard.png';
import curlybob from '../assets/examples/curlybob.png';
import fringe from '../assets/examples/fringe.png';
import pixie from '../assets/examples/pixie.png';
import pompadour from '../assets/examples/pompadour.png';
import quiff from '../assets/examples/quiff.png';
import roundwaves from '../assets/examples/roundwaves.png';
import shaved from '../assets/examples/shaved.png';
import sidefringe from '../assets/examples/sidefringe.png';
import sidepart from '../assets/examples/sidepart.png';
import tiedback from '../assets/examples/tiedback.png';
import tightcurls from '../assets/examples/tightcurls.png';
import topknot from '../assets/examples/topknot.png';
import type { Hair } from './prompt';

export const EXAMPLES: Record<Hair, ArrayBuffer[]> = {
  short: [sidepart, pompadour, quiff],
  bob: [bluntbob, asymbob, pixie],
  long: [fringe, sidefringe, roundwaves],
  curly: [tightcurls, curlybob, afro],
  tied: [tiedback, braid, topknot],
  bald: [baldstache, shaved, buzzbeard],
  covered: [baldstache, shaved, buzzbeard],
};
