// App-wide toast notifications.
//
//   import { toast } from '../toast';
//   toast.success('Deal created in Bigin');
//   toast.error('Bigin rejected the deal: …');
//
// A tiny store, not a context: any module can raise a toast without being
// wired to a provider, and <Toaster/> (mounted once in App) renders them.
// Errors stay longer than successes, and every toast can be dismissed.

const DURATION = { success: 3500, info: 4000, error: 7000 };
const MAX_VISIBLE = 4;

let items = [];
let nextId = 1;
const listeners = new Set();

const emit = () => listeners.forEach((fn) => fn(items));

function dismiss(id) {
  items = items.filter((t) => t.id !== id);
  emit();
}

function show(kind, message, { duration } = {}) {
  const text = String(message || '').trim();
  if (!text) return null;
  // The same message twice in a row (a double click) shows once.
  const dup = items.find((t) => t.kind === kind && t.message === text);
  if (dup) return dup.id;
  const id = nextId++;
  items = [...items, { id, kind, message: text }].slice(-MAX_VISIBLE);
  emit();
  setTimeout(() => dismiss(id), duration ?? DURATION[kind] ?? 4000);
  return id;
}

export const toast = {
  success: (m, o) => show('success', m, o),
  error: (m, o) => show('error', m, o),
  info: (m, o) => show('info', m, o),
  dismiss,
};

export function subscribeToasts(fn) {
  listeners.add(fn);
  fn(items);
  return () => listeners.delete(fn);
}
