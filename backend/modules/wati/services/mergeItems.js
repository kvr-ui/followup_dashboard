// One lead's chat can be split over two providers: WATI up to the switch, the
// FOCAS CRM after it. A sync replaces what it just read from its own provider
// and keeps everything saved from the other one. No I/O.

const SAME_MS = 60 * 1000;

const sourceOf = (i) => i.source || 'wati'; // items saved before the switch have no source

const isTwin = (a, b) => a.text && a.text === b.text && Math.abs(new Date(a.at) - new Date(b.at)) <= SAME_MS;

/**
 * @param {object[]} saved    items in the database
 * @param {object[]} fetched  items just read, all from `source`
 * @param {string} source     wati | wacrm
 */
function mergeItems(saved, fetched, source) {
  // While both providers serve one number, each records the same message.
  const kept = saved.filter((i) => sourceOf(i) !== source && !fetched.some((f) => isTwin(i, f)));
  return [...kept, ...fetched].sort((a, b) => new Date(a.at) - new Date(b.at));
}

module.exports = { mergeItems };
